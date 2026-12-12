import hashlib
import json
import math
import re
import time
from bisect import bisect_left
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import uuid4

import flexpolyline
import httpx
from django.conf import settings
from django.core.cache import caches
from django.core.exceptions import RequestDataTooBig, TooManyFieldsSent
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.http.request import UnreadablePostError
from django.views.decorators.csrf import ensure_csrf_cookie
from pyproj import Geod
from redis.exceptions import RedisError
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

METRES_PER_MILE = 1609.344
MAX_ROUTE_METRES = round(750 * METRES_PER_MILE)
MAX_CHECKPOINTS = 80
MAX_ROUTES = 3
MAX_SECTIONS = 64
MAX_SECTION_VERTICES = 40_000
MAX_ROUTE_VERTICES = 60_000
MAX_ANALYSIS_BYTES = 1_500_000
MAX_GEOCODE_RESULTS = 5
GEOD = Geod(ellps="WGS84")

HERE_ENDPOINTS = {
    "autocomplete": "https://autocomplete.search.hereapi.com/v1/autocomplete",
    "geocode": "https://geocode.search.hereapi.com/v1/geocode",
    "lookup": "https://lookup.search.hereapi.com/v1/lookup",
    "routing": "https://router.hereapi.com/v8/routes",
}
KNOWN_NOTICE_CODES = frozenset(
    {
        "violatedBlockedRoad",
        "violatedVehicleRestriction",
        "violatedAdminWideVehicleRestriction",
        "violatedZoneRestriction",
        "violatedTurnRestriction",
        "violatedAvoidTruckRoadType",
        "violatedAvoidSeasonalClosure",
        "seasonalClosure",
        "travelTimeExceedsDriverWorkHours",
        "vehicleRestriction",
        "zoneRestriction",
        "turnRestriction",
        "simplePolyline",
        "violatedAvoidControlledAccessHighway",
        "violatedAvoidTollRoad",
        "violatedAvoidTunnel",
        "violatedAvoidDifficultTurns",
        "violatedAvoidUturns",
        "violatedEmergencyGate",
        "noRouteFound",
    }
)
LOCATION_ID = re.compile(r"[A-Za-z0-9:._~+/=-]{1,256}")
DEPARTURE = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)")
LOAD = re.compile(r"[0-9]{1,6}(?:\.[0-9]{1,3})?")
POLYLINE_FORMAT = re.compile(r"(?:[g-z0-9_-]{0,12}[A-Za-f]){6,}+")
THROTTLED = "The routing service is busy. Try again shortly."
PROVIDER_UNAVAILABLE = "The location and routing service is temporarily unavailable."
INVALID_PROVIDER = "The location and routing service returned an invalid response."


class ApiProblem(Exception):
    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        fields: dict[str, str] | None = None,
        suggestions: list[dict[str, str]] | None = None,
        retry_after: int | None = None,
        allow: str | None = None,
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.message = message
        self.fields = fields
        self.suggestions = suggestions
        self.retry_after = retry_after
        self.allow = allow


class ProviderDataError(ValueError):
    """The upstream response cannot be interpreted safely."""


class RouteLimitExceeded(ValueError):
    """A route exceeds the supported road distance or checkpoint count."""


type Coordinate = tuple[float, float]
type Endpoint = Literal["autocomplete", "geocode", "lookup", "routing"]


@dataclass(frozen=True, slots=True)
class LocationInput:
    field: str
    value: str
    is_id: bool


@dataclass(frozen=True, slots=True)
class TripInput:
    origin: LocationInput
    destination: LocationInput
    departure: datetime
    load_lb: Decimal
    spacing_miles: int


@dataclass(frozen=True, slots=True)
class Candidate:
    id: str
    label: str
    coordinates: Coordinate
    score: float | None

    def suggestion(self) -> dict[str, str]:
        return {"id": self.id, "label": self.label}


# HTTP handlers


def routing_request_limits(
    get_response: Callable[[HttpRequest], HttpResponse],
) -> Callable[[HttpRequest], HttpResponse]:
    def bounded(request: HttpRequest) -> HttpResponse:
        if request.path_info == "/api/routes/analyze/" and request.method == "POST":
            try:
                if not request.content_type and not request.body:
                    raise invalid_input({"form": "Enter an origin and destination."})
                # Bound form parsing before Django's CSRF middleware reads request.POST.
                if request.content_type != "application/x-www-form-urlencoded" or (
                    request.encoding and request.encoding.lower() != "utf-8"
                ):
                    raise ApiProblem(415, "unsupported_content_type", "Submit UTF-8 form data.")
                if len(request.body) > settings.DATA_UPLOAD_MAX_MEMORY_SIZE:
                    raise RequestDataTooBig
                _ = request.POST
            except (ApiProblem, RequestDataTooBig, TooManyFieldsSent) as problem:
                return problem_response(problem, uuid4().hex)
            except (ValueError, UnreadablePostError):
                return problem_response(
                    invalid_input({"form": "Submit valid form data."}), uuid4().hex
                )
        return get_response(request)

    return bounded


@api_view(["GET", "HEAD"])
def health(request: Request) -> Response:
    return Response({"status": "ok"}, headers={"Cache-Control": "no-store"})


@ensure_csrf_cookie
def suggestions(request: HttpRequest) -> JsonResponse:
    request_id = uuid4().hex
    try:
        require_method(request, "GET")
        if len(request.META.get("QUERY_STRING", "")) > 2048:
            raise ApiProblem(413, "request_too_large", "The location query is too large.")
        q = clean_address(request.GET.get("q", ""), minimum=3)
        if q is None or set(request.GET) != {"q"} or len(request.GET.getlist("q")) != 1:
            raise invalid_input(
                {"q": "Enter one address, city, or postal code (3–128 characters)."}
            )
        limit_request(request, "suggestions", 60)
        with HereClient() as here:
            data = {"suggestions": here.suggest(q)}
        return api_json(data, request_id)
    except (ApiProblem, ProviderDataError, TooManyFieldsSent) as problem:
        return problem_response(problem, request_id)


def analyze(request: HttpRequest) -> JsonResponse:
    request_id = uuid4().hex
    try:
        require_method(request, "POST")
        trip = parse_trip(request)
        limit_request(request, "routing", 12)
        with HereClient() as here:
            origin = here.resolve(trip.origin)
            destination = here.resolve(trip.destination)
            _, _, straight_line = GEOD.inv(*origin, *destination)
            if straight_line > MAX_ROUTE_METRES + 1:
                raise route_too_long()
            if straight_line < 1:
                raise invalid_input(
                    {"destination": "Choose a destination distinct from the origin."}
                )
            result = normalize_routes(here.route(origin, destination, trip.departure), trip)
        response = api_json(result, request_id)
        if len(response.content) > MAX_ANALYSIS_BYTES:
            raise ApiProblem(502, "route_payload_too_large", "The route geometry is too large.")
        return response
    except (ApiProblem, ProviderDataError, RequestDataTooBig, TooManyFieldsSent) as problem:
        return problem_response(problem, request_id)


def csrf_failure(request: HttpRequest, reason: str = "") -> JsonResponse:
    problem = ApiProblem(403, "csrf_failed", "Refresh the page and try again.")
    return problem_response(problem, uuid4().hex)


def require_method(request: HttpRequest, method: str) -> None:
    if request.method != method:
        raise ApiProblem(
            405, "method_not_allowed", f"Use {method} for this endpoint.", allow=method
        )


def api_json(data: dict, request_id: str, *, status: int = 200) -> JsonResponse:
    return JsonResponse(
        data,
        status=status,
        headers={
            "Cache-Control": "no-store",
            "X-Request-ID": request_id,
            "Referrer-Policy": "no-referrer",
        },
    )


def problem_response(
    problem: ApiProblem | ProviderDataError | RequestDataTooBig | TooManyFieldsSent,
    request_id: str,
) -> JsonResponse:
    if isinstance(problem, ProviderDataError):
        problem = ApiProblem(502, "invalid_provider_response", INVALID_PROVIDER)
    if isinstance(problem, (RequestDataTooBig, TooManyFieldsSent)):
        problem = ApiProblem(413, "request_too_large", "The request exceeds the supported size.")
    error: dict = {"code": problem.code, "message": problem.message, "requestId": request_id}
    if problem.fields:
        error["fields"] = problem.fields
    if problem.suggestions:
        error["suggestions"] = problem.suggestions
    response = api_json({"error": error}, request_id, status=problem.status)
    if problem.allow:
        response["Allow"] = problem.allow
    if problem.retry_after is not None:
        response["Retry-After"] = str(problem.retry_after)
    return response


def invalid_input(fields: dict[str, str]) -> ApiProblem:
    return ApiProblem(400, "invalid_input", "Check the highlighted fields.", fields=fields)


def route_too_long() -> ApiProblem:
    return ApiProblem(422, "route_too_long", "Choose a trip within the 750-mile route limit.")


# Input parsing and quotas


def clean_address(value: str, *, minimum: int = 2) -> str | None:
    text = value.strip()
    if not (minimum <= len(text) <= len(value) <= 128 and value.isprintable()):
        return None
    return text if "\ufffd" not in text and any(char.isalnum() for char in text) else None


def parse_trip(request: HttpRequest) -> TripInput:
    permitted = {
        "originId",
        "originAddress",
        "destinationId",
        "destinationAddress",
        "departureAt",
        "loadLb",
        "spacingMiles",
    }
    if any(key not in permitted or len(values) != 1 for key, values in request.POST.lists()):
        raise invalid_input({"form": "Send one value for each supported field."})

    origin = parse_location_input(
        "origin", request.POST.get("originId"), request.POST.get("originAddress")
    )
    destination = parse_location_input(
        "destination", request.POST.get("destinationId"), request.POST.get("destinationAddress")
    )
    departure = parse_utc(request.POST.get("departureAt"))
    now = datetime.now(UTC)
    if departure is None:
        raise invalid_input({"departureAt": "Enter an RFC 3339 date and time with a UTC offset."})
    if departure < now - timedelta(minutes=1) or departure > now + timedelta(days=7):
        raise ApiProblem(
            422,
            "departure_out_of_range",
            "Choose a departure in the next seven days.",
            fields={"departureAt": "The departure is outside the supported window."},
        )
    load = request.POST.get("loadLb", "")
    if not LOAD.fullmatch(load):
        raise invalid_input({"loadLb": "Enter 0–999999.999 pounds of cargo."})
    spacing = request.POST.get("spacingMiles", "")
    if spacing not in {"10", "25", "50"}:
        raise invalid_input({"spacingMiles": "Choose 10, 25, or 50 miles."})
    return TripInput(origin, destination, departure, Decimal(load), int(spacing))


def parse_location_input(name: str, location_id: str | None, address: str | None) -> LocationInput:
    if location_id is not None and address is None and LOCATION_ID.fullmatch(location_id):
        return LocationInput(name, location_id, True)
    if address is not None and location_id is None and (cleaned := clean_address(address)):
        return LocationInput(name, cleaned, False)
    raise invalid_input({name: "Choose a suggestion or enter one address, city, or postal code."})


def parse_utc(value: object) -> datetime | None:
    if not isinstance(value, str) or not DEPARTURE.fullmatch(value) or value.endswith("-00:00"):
        return None
    # fromisoformat normalizes invalid offset minutes, so enforce RFC 3339 first.
    if not value.endswith("Z") and (int(value[-5:-3]) > 23 or int(value[-2:]) > 59):
        return None
    try:
        return datetime.fromisoformat(value).astimezone(UTC)
    except (ValueError, OverflowError):
        return None


def iso_utc(value: datetime) -> str:
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def limit_request(request: HttpRequest, operation: str, limit: int) -> None:
    # REMOTE_ADDR is the socket peer. Ingress enforces per-client limits behind a proxy.
    peer = request.META.get("REMOTE_ADDR", "")
    identity = hashlib.sha256(peer.encode()).hexdigest()[:24]
    consume_quota(f"{operation}:{identity}", 60, limit, status=429)


def consume_quota(bucket: str, period: int, limit: int, *, status: int) -> None:
    window, elapsed = divmod(time.time(), period)
    key = f"{bucket}:{period}:{int(window)}"
    try:
        cache = caches["here_limits"]
        if cache.add(key, 1, timeout=period + 1):
            return
        if cache.incr(key) <= limit:
            return
    except (OSError, ValueError, TypeError, RedisError):
        raise ApiProblem(503, "rate_limit_unavailable", THROTTLED) from None
    code = "rate_limited" if status == 429 else "provider_budget_exhausted"
    raise ApiProblem(status, code, THROTTLED, retry_after=math.ceil(period - elapsed))


# HERE adapter. Upstream payloads and credentials stay inside this boundary.


class HereClient:
    def __init__(self) -> None:
        if not settings.HERE_LIVE_ENABLED or not settings.HERE_API_KEY:
            raise ApiProblem(503, "provider_not_configured", PROVIDER_UNAVAILABLE)
        if not settings.DEBUG and (
            settings.CACHES["here_limits"]["BACKEND"]
            != "django.core.cache.backends.redis.RedisCache"
        ):
            raise ApiProblem(503, "provider_not_configured", PROVIDER_UNAVAILABLE)
        self.quotas: dict[int, int] = {}
        for period, quota in settings.HERE_QUOTAS.items():
            if not isinstance(quota, str) or not re.fullmatch(r"[1-9][0-9]{0,8}", quota):
                raise ApiProblem(503, "provider_not_configured", PROVIDER_UNAVAILABLE)
            self.quotas[period] = int(quota)
        self.deadline = time.monotonic() + 10
        self.client = httpx.Client(
            follow_redirects=False,
            trust_env=False,
            headers={"Accept": "application/json", "Accept-Encoding": "identity"},
        )

    def __enter__(self) -> "HereClient":
        return self

    def __exit__(self, *args: object) -> None:
        self.client.close()

    def suggest(self, query: str) -> list[dict[str, str]]:
        payload = self.get("autocomplete", {"q": query, "in": "countryCode:USA", "limit": 5})
        suggestions = [location_summary(item) for item in object_list(payload, "items", maximum=5)]
        return [dict(zip(("id", "label"), item, strict=True)) for item in suggestions]

    def resolve(self, location: LocationInput) -> Coordinate:
        if location.is_id:
            payload = self.get("lookup", {"id": location.value})
            candidates = [] if payload is None else [candidate_from(payload)]
        else:
            payload = self.get(
                "geocode",
                {"q": location.value, "in": "countryCode:USA", "limit": MAX_GEOCODE_RESULTS},
            )
            candidates = [
                candidate_from(item)
                for item in object_list(payload, "items", maximum=MAX_GEOCODE_RESULTS)
            ]
        return resolve_candidate(candidates, location.field)

    def route(self, origin: Coordinate, destination: Coordinate, departure: datetime) -> dict:
        result = self.get(
            "routing",
            {
                "origin": here_coordinate(origin),
                "destination": here_coordinate(destination),
                "transportMode": "truck",
                "alternatives": MAX_ROUTES - 1,
                "departureTime": iso_utc(departure),
                "return": "polyline,summary,travelSummary",
                "spans": "length,duration,dynamicSpeedInfo,truckAttributes",
            },
        )
        return object_value(result)

    def get(self, endpoint: Endpoint, params: dict[str, str | int]) -> dict | None:
        for attempt in range(2):
            if self.deadline <= time.monotonic():
                break
            for period, limit in self.quotas.items():
                consume_quota("provider", period, limit, status=503)
            try:
                return self.read(endpoint, params)
            except httpx.ConnectTimeout:
                if attempt:
                    break
                # A connection timeout occurred before a request could reach HERE.
            except httpx.TimeoutException:
                break
            except httpx.HTTPError:
                raise ApiProblem(503, "provider_unavailable", PROVIDER_UNAVAILABLE) from None
        raise ApiProblem(504, "provider_timeout", "The location and routing service timed out.")

    def read(self, endpoint: Endpoint, params: dict[str, str | int]) -> dict | None:
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise httpx.ReadTimeout("Provider deadline exceeded.")
        timeout = httpx.Timeout(min(5, remaining), connect=min(2, remaining))
        with self.client.stream(
            "GET",
            HERE_ENDPOINTS[endpoint],
            params={**params, "apiKey": settings.HERE_API_KEY},
            timeout=timeout,
        ) as response:
            if response.status_code == 404 and endpoint == "lookup":
                return None
            check_provider_status(response)
            if (
                response.headers.get("content-encoding", "identity").lower() != "identity"
                or response.headers.get("content-type", "").partition(";")[0].strip().lower()
                != "application/json"
            ):
                raise ProviderDataError
            limit = 4_194_304 if endpoint == "routing" else 262_144
            body = bytearray()
            for chunk in response.iter_raw():
                if self.deadline <= time.monotonic():
                    raise httpx.ReadTimeout("Provider deadline exceeded.")
                if len(body) + len(chunk) > limit:
                    raise ProviderDataError
                body.extend(chunk)
        try:
            return object_value(json.loads(body))
        except (ValueError, RecursionError):
            raise ProviderDataError from None


def check_provider_status(response: httpx.Response) -> None:
    status = response.status_code
    if status == 200:
        return
    if status == 429:
        value = response.headers.get("retry-after", "")
        retry_after = min(int(value), 300) if re.fullmatch(r"[1-9][0-9]{0,4}", value) else 30
        raise ApiProblem(503, "provider_rate_limited", THROTTLED, retry_after=retry_after)
    if status in {401, 403} or status >= 500:
        raise ApiProblem(503, "provider_unavailable", PROVIDER_UNAVAILABLE)
    raise ProviderDataError


def here_coordinate(point: Coordinate) -> str:
    longitude, latitude = point
    return f"{latitude:.7f},{longitude:.7f}"


def object_value(value: object) -> dict:
    if not isinstance(value, dict):
        raise ProviderDataError
    return value


def object_list(payload: object, key: str, *, maximum: int, optional: bool = False) -> list[dict]:
    values = object_value(payload).get(key, [] if optional else None)
    if not isinstance(values, list) or len(values) > maximum:
        raise ProviderDataError
    return [object_value(value) for value in values]


def finite_number(value: object) -> float:
    if type(value) not in (float, int) or abs(value) > 1_000_000_000 or not math.isfinite(value):
        raise ProviderDataError
    return float(value)


def coordinate(longitude: object, latitude: object) -> Coordinate:
    lng, lat = finite_number(longitude), finite_number(latitude)
    if not (-180 <= lng <= 180 and -90 <= lat <= 90):
        raise ProviderDataError
    return lng, lat


def location_summary(item: dict) -> tuple[str, str]:
    location_id = item.get("id")
    address = object_value(item.get("address", {}))
    label = address.get("label") or item.get("title")
    if (
        not isinstance(location_id, str)
        or not LOCATION_ID.fullmatch(location_id)
        or not isinstance(label, str)
        or len(label) > 240
        or not label.strip().isprintable()
    ):
        raise ProviderDataError
    return location_id, label.strip()


def candidate_from(item: dict) -> Candidate:
    location_id, label = location_summary(item)
    address = object_value(item.get("address"))
    if address.get("countryCode") != "USA":
        raise ApiProblem(422, "unsupported_location", "Choose an origin and destination in the US.")
    position = object_value(item.get("position"))
    point = coordinate(position.get("lng"), position.get("lat"))
    access = object_list(item, "access", maximum=20, optional=True)
    if access:
        point = coordinate(access[0].get("lng"), access[0].get("lat"))
    score = object_value(item.get("scoring", {})).get("queryScore")
    score = finite_number(score) if score is not None else None
    if score is not None and not 0 <= score <= 1:
        raise ProviderDataError
    return Candidate(location_id, label, point, score)


def resolve_candidate(candidates: list[Candidate], field: str) -> Coordinate:
    viable = [
        candidate for candidate in candidates if candidate.score is None or candidate.score >= 0.65
    ]
    if not viable:
        raise ApiProblem(
            422,
            "location_not_found",
            "An address could not be resolved.",
            fields={field: "Try a more specific address or select a suggestion."},
        )
    distinct: dict[Coordinate, Candidate] = {}
    for candidate in viable:
        distinct.setdefault(candidate.coordinates, candidate)
    ranked = sorted(
        distinct.values(),
        key=lambda item: item.score if item.score is not None else -1,
        reverse=True,
    )
    best = ranked[0]
    if len(ranked) == 1 or (
        best.score is not None
        and best.score >= 0.9
        and all(item.score is not None and best.score - item.score >= 0.15 for item in ranked[1:])
    ):
        return best.coordinates
    raise ApiProblem(
        422,
        "ambiguous_location",
        "More than one location matches the address.",
        fields={field: "Select a location or enter a more specific address."},
        suggestions=[item.suggestion() for item in ranked],
    )


# Normalized road geometry and timing. No Django request or provider transport is needed here.


@dataclass(frozen=True, slots=True)
class RoadGeometry:
    points: tuple[Coordinate, ...]
    cumulative_m: tuple[float, ...]
    bearings: tuple[float, ...]

    def interpolate(self, start: int, end: int, fraction: float) -> Coordinate:
        if fraction <= 0:
            return self.points[start]
        if fraction >= 1:
            return self.points[end]
        start_m, end_m = self.cumulative_m[start], self.cumulative_m[end]
        target = start_m + fraction * (end_m - start_m)
        if target <= start_m:
            return self.points[start]
        edge_end = bisect_left(self.cumulative_m, target, start + 1, end + 1)
        point = self.points[edge_end - 1]
        lng, lat, _ = GEOD.fwd(
            *point,
            self.bearings[edge_end - 1],
            target - self.cumulative_m[edge_end - 1],
        )
        return lng, lat


@dataclass(frozen=True, slots=True)
class RoadSpan:
    start: int
    end: int
    distance_m: float
    duration_s: float


@dataclass(frozen=True, slots=True)
class TimedSection:
    geometry: RoadGeometry
    distance_m: int
    movement_departure: datetime
    movement_arrival: datetime
    starts_at: datetime
    ends_at: datetime
    spans: tuple[RoadSpan, ...]
    quality: Literal["span", "section"]


@dataclass(frozen=True, slots=True)
class TimedRoute:
    sections: tuple[TimedSection, ...]
    distance_m: int
    departure: datetime
    arrival: datetime
    geometry: tuple[tuple[Coordinate, ...], ...]
    notices: tuple[tuple[str, str], ...]

    @property
    def duration_s(self) -> float:
        return (self.arrival - self.departure).total_seconds()


def decode_geometry(encoded: object, max_vertices: int) -> RoadGeometry:
    if (
        not isinstance(encoded, str)
        or len(encoded) > 300_000
        or not POLYLINE_FORMAT.fullmatch(encoded)
    ):
        raise ProviderDataError
    points = []
    try:
        for point in flexpolyline.iter_decode(encoded):
            lat, lng = point[:2]
            points.append(coordinate(lng, lat))
            if len(points) > max_vertices:
                raise ProviderDataError
    except (ValueError, IndexError, OverflowError):
        raise ProviderDataError from None
    if len(points) < 2:
        raise ProviderDataError

    starts, ends = points[:-1], points[1:]
    start_lng, start_lat = zip(*starts, strict=True)
    end_lng, end_lat = zip(*ends, strict=True)
    bearings, _, edge_lengths = GEOD.inv(start_lng, start_lat, end_lng, end_lat)
    cumulative = [0.0]
    for length in edge_lengths:
        cumulative.append(cumulative[-1] + length)
    return RoadGeometry(tuple(points), tuple(cumulative), tuple(bearings))


def nonnegative_int(value: object, *, maximum: int) -> int:
    if type(value) is not int or not 0 <= value <= maximum:
        raise ProviderDataError
    return value


def section_summary(section: dict, key: str) -> tuple[int, int]:
    summary = object_value(section.get(key))
    return (
        nonnegative_int(summary.get("length"), maximum=40_100_000),
        nonnegative_int(summary.get("duration"), maximum=7 * 86_400),
    )


def action_seconds(section: dict, key: str) -> int:
    return sum(
        nonnegative_int(action.get("duration"), maximum=7 * 86_400)
        for action in object_list(section, key, maximum=64, optional=True)
    )


def section_time(section: dict, event: str) -> datetime:
    value = parse_utc(object_value(section.get(event)).get("time"))
    if value is None:
        raise ProviderDataError
    return value


def reconcilable(total: int, reference: int, count: int) -> bool:
    tolerance = min(max(2, count / 2 + 1), max(2, reference * 0.01))
    return abs(total - reference) <= tolerance


def normalize_spans(
    section: dict,
    geometry: RoadGeometry,
    distance_m: int,
    duration_s: int,
    elapsed_s: float,
) -> tuple[tuple[RoadSpan, ...], Literal["span", "section"]]:
    last_index = len(geometry.points) - 1
    raw = object_list(section, "spans", maximum=len(geometry.points), optional=True)
    offsets = [nonnegative_int(item.get("offset"), maximum=last_index) for item in raw]
    if offsets and (offsets[0] != 0 or sorted(set(offsets)) != offsets):
        raise ProviderDataError

    if not raw:
        return (RoadSpan(0, last_index, distance_m, elapsed_s),), "section"

    incomplete = False
    for item in raw:
        for key, maximum in (("length", 40_100_000), ("duration", 7 * 86_400)):
            value = item.get(key)
            if value is None:
                incomplete = True
            else:
                nonnegative_int(value, maximum=maximum)
    if incomplete:
        return (RoadSpan(0, last_index, distance_m, elapsed_s),), "section"

    metres = [item["length"] for item in raw]
    seconds = [item["duration"] for item in raw]
    total_m, total_s = sum(metres), sum(seconds)
    if not (
        total_m
        and total_s
        and reconcilable(total_m, distance_m, len(raw))
        and reconcilable(total_s, duration_s, len(raw))
    ):
        raise ProviderDataError

    spans = []
    for start, end, length, duration in zip(
        offsets, offsets[1:] + [last_index], metres, seconds, strict=True
    ):
        geometry_m = geometry.cumulative_m[end] - geometry.cumulative_m[start]
        if (length and geometry_m <= 0) or (not length and geometry_m > 1):
            raise ProviderDataError
        # Reconcile small rounding differences while keeping relative distances and speeds.
        spans.append(
            RoadSpan(start, end, length * distance_m / total_m, duration * elapsed_s / total_s)
        )
    return tuple(spans), "span"


def normalize_section(section: dict, max_vertices: int) -> TimedSection:
    distance_m, total_s = section_summary(section, "summary")
    travel_m, travel_s = section_summary(section, "travelSummary")
    if distance_m > MAX_ROUTE_METRES:
        raise RouteLimitExceeded
    if not (distance_m > 0 and travel_s > 0 and distance_m == travel_m):
        raise ProviderDataError

    movement_departure = section_time(section, "departure")
    movement_arrival = section_time(section, "arrival")
    elapsed = (movement_arrival - movement_departure).total_seconds()
    before, after = action_seconds(section, "preActions"), action_seconds(section, "postActions")
    if elapsed <= 0 or abs(elapsed - travel_s) > 2 or abs(travel_s + before + after - total_s) > 2:
        raise ProviderDataError

    geometry = decode_geometry(section.get("polyline"), max_vertices)
    if abs(geometry.cumulative_m[-1] - distance_m) > max(25, distance_m * 0.25):
        raise ProviderDataError
    if geometry.cumulative_m[-1] <= 0:
        raise ProviderDataError
    spans, quality = normalize_spans(section, geometry, distance_m, travel_s, elapsed)
    return TimedSection(
        geometry,
        distance_m,
        movement_departure,
        movement_arrival,
        movement_departure - timedelta(seconds=before),
        movement_arrival + timedelta(seconds=after),
        spans,
        quality,
    )


def joined_geometry(sections: tuple[TimedSection, ...]) -> tuple[tuple[Coordinate, ...], ...]:
    lines: list[list[Coordinate]] = []
    for section in sections:
        points: list[Coordinate] = []
        for lng, lat in section.geometry.points:
            point = (round(lng, 7), round(lat, 7))
            if not points or point != points[-1]:
                points.append(point)
        if len(points) < 2:
            raise ProviderDataError
        if not lines:
            lines.append(points)
        elif lines[-1][-1] == points[0]:
            lines[-1].extend(points[1:])
        else:
            _, _, gap = GEOD.inv(*lines[-1][-1], *points[0])
            if gap > 25:
                raise ProviderDataError
            lines.append(points)
    return tuple(tuple(line) for line in lines)


def notices(payload: dict) -> list[tuple[str, str]]:
    result = []
    for item in object_list(payload, "notices", maximum=100, optional=True):
        severity, code = item.get("severity"), item.get("code")
        if not isinstance(severity, str) or severity not in {"info", "warning", "critical"}:
            raise ProviderDataError
        if not isinstance(code, str) or not code:
            raise ProviderDataError
        result.append((severity, code if code in KNOWN_NOTICE_CODES else "unrecognized_notice"))
    return result


def normalize_route(
    raw: dict, departure: datetime, global_notices: list[tuple[str, str]]
) -> TimedRoute:
    raw_sections = object_list(raw, "sections", maximum=MAX_SECTIONS)
    if not raw_sections:
        raise ProviderDataError
    normalized_sections = []
    vertices_remaining = MAX_ROUTE_VERTICES
    for section in raw_sections:
        normalized = normalize_section(section, min(vertices_remaining, MAX_SECTION_VERTICES))
        normalized_sections.append(normalized)
        vertices_remaining -= len(normalized.geometry.points)
    sections = tuple(normalized_sections)
    distance = sum(section.distance_m for section in sections)
    if distance > MAX_ROUTE_METRES:
        raise RouteLimitExceeded
    alignment = departure - sections[0].starts_at
    if abs(alignment.total_seconds()) > 2 or any(
        previous.ends_at > following.starts_at
        for previous, following in zip(sections[:-1], sections[1:], strict=True)
    ):
        raise ProviderDataError

    all_notices = global_notices + notices(raw)
    for section in raw_sections:
        all_notices.extend(notices(section))
    return TimedRoute(
        sections,
        distance,
        departure,
        sections[-1].ends_at + alignment,
        joined_geometry(sections),
        tuple(dict.fromkeys(all_notices)),
    )


def checkpoint_distances(distance_m: int, spacing_miles: int) -> list[float]:
    spacing_m = spacing_miles * METRES_PER_MILE
    distances = [0.0]
    while spacing_m * len(distances) < distance_m - 1:
        if len(distances) >= MAX_CHECKPOINTS - 1:
            raise RouteLimitExceeded
        distances.append(spacing_m * len(distances))
    return [*distances, float(distance_m)]


def checkpoint(distance: float, point: Coordinate, eta: datetime, quality: str) -> dict:
    return {
        "distanceM": round(distance, 3),
        "coordinates": [round(value, 7) for value in point],
        "eta": iso_utc(eta),
        "etaQuality": quality,
        "weather": None,
        "risk": None,
    }


def checkpoint_location(section: TimedSection, distance: float) -> tuple[Coordinate, datetime]:
    metres, seconds = 0.0, 0.0
    for span in section.spans:
        if span.distance_m > 0 and distance <= metres + span.distance_m + 1e-6:
            fraction = min(1.0, (distance - metres) / span.distance_m)
            return (
                section.geometry.interpolate(span.start, span.end, fraction),
                section.movement_departure
                + timedelta(seconds=seconds + span.duration_s * fraction),
            )
        metres += span.distance_m
        seconds += span.duration_s
    raise ProviderDataError


def route_checkpoints(route: TimedRoute, spacing_miles: int) -> list[dict]:
    first, last = route.sections[0], route.sections[-1]
    alignment = route.departure - first.starts_at
    distances = checkpoint_distances(route.distance_m, spacing_miles)
    points = [checkpoint(0, first.geometry.points[0], route.departure, "scheduled")]
    section_index, preceding_m = 0, 0
    for target in distances[1:-1]:
        section = route.sections[section_index]
        while target > preceding_m + section.distance_m:
            preceding_m += section.distance_m
            section_index += 1
            section = route.sections[section_index]
        point, eta = checkpoint_location(section, target - preceding_m)
        points.append(checkpoint(target, point, eta + alignment, section.quality))
    points.append(
        checkpoint(route.distance_m, last.geometry.points[-1], route.arrival, "scheduled")
    )
    return points


def route_response(route: TimedRoute, route_id: str, spacing_miles: int) -> dict:
    critical = any(severity == "critical" for severity, _ in route.notices)
    qualities = {section.quality for section in route.sections}
    reasons = ["weather_not_evaluated"]
    if critical:
        reasons.append("critical_routing_notice")
    if "section" in qualities:
        reasons.append("section_eta_estimate")
    return {
        "id": route_id,
        "geometry": (
            {"type": "LineString", "coordinates": route.geometry[0]}
            if len(route.geometry) == 1
            else {"type": "MultiLineString", "coordinates": route.geometry}
        ),
        "distanceM": route.distance_m,
        "durationS": route.duration_s,
        "departureAt": iso_utc(route.departure),
        "arrivalAt": iso_utc(route.arrival),
        "sectionCount": len(route.sections),
        "etaQuality": "mixed" if len(qualities) > 1 else next(iter(qualities)),
        "notices": [{"severity": severity, "code": code} for severity, code in route.notices],
        "checkpoints": route_checkpoints(route, spacing_miles),
        "riskSummary": None,
        "eligibility": {"eligible": False if critical else None, "reasons": reasons},
    }


def route_warnings(count: int, invalid: int, limited: int, duplicates: int) -> list[dict[str, str]]:
    warnings = []
    if count < MAX_ROUTES:
        warnings.append(
            {
                "code": "fewer_routes_available",
                "message": f"{count} of {MAX_ROUTES} distinct routes are available.",
            }
        )
    if invalid:
        warnings.append(
            {
                "code": "invalid_routes_omitted",
                "message": "Some routes had inconsistent road data and were omitted.",
            }
        )
    if limited:
        warnings.append(
            {
                "code": "routes_over_limit",
                "message": "Some routes exceeded the supported route limits.",
            }
        )
    if duplicates:
        warnings.append(
            {"code": "duplicate_routes_omitted", "message": "Duplicate route options were omitted."}
        )
    return warnings


def normalize_routes(payload: dict, trip: TripInput) -> dict:
    raw_routes = object_list(payload, "routes", maximum=MAX_ROUTES)
    if not raw_routes:
        raise ApiProblem(422, "no_routes", "No truck route is available for this trip.")
    global_notices = notices(payload)
    routes: list[TimedRoute] = []
    seen_ids: set[str] = set()
    geometry_indices: dict[tuple[tuple[Coordinate, ...], ...], int] = {}
    invalid = limited = duplicates = 0
    for raw in raw_routes:
        provider_id = raw.get("id")
        try:
            if not isinstance(provider_id, str) or not 1 <= len(provider_id) <= 256:
                raise ProviderDataError
            route = normalize_route(raw, trip.departure, global_notices)
            # Different section boundaries can yield identical connected geometry.
            if (duplicate_index := geometry_indices.get(route.geometry)) is not None:
                previous = routes[duplicate_index]
                merged = tuple(dict.fromkeys(previous.notices + route.notices))
                routes[duplicate_index] = replace(previous, notices=merged)
                seen_ids.add(provider_id)
                duplicates += 1
                continue
            if provider_id in seen_ids:
                raise ProviderDataError
            checkpoint_distances(route.distance_m, trip.spacing_miles)
            geometry_indices[route.geometry] = len(routes)
            routes.append(route)
            seen_ids.add(provider_id)
        except RouteLimitExceeded:
            limited += 1
        except (ProviderDataError, OverflowError):
            invalid += 1
    if not routes:
        if invalid:
            raise ProviderDataError
        raise route_too_long()
    return {
        "generatedAt": iso_utc(datetime.now(UTC)),
        "expiresAt": None,
        "requestedRouteCount": MAX_ROUTES,
        "routes": [
            route_response(route, f"route-{index}", trip.spacing_miles)
            for index, route in enumerate(routes, 1)
        ],
        "recommendation": None,
        "corridor": None,
        "warnings": route_warnings(len(routes), invalid, limited, duplicates),
    }
