import hashlib
import json
import math
import re
import time
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from enum import IntEnum
from fractions import Fraction
from threading import Lock
from typing import Literal
from uuid import uuid4

import flexpolyline
import httpx
from django.conf import settings
from django.core.cache import caches
from django.core.cache.backends.redis import RedisCache
from django.core.exceptions import RequestDataTooBig, TooManyFieldsSent
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.http.request import UnreadablePostError
from django.views.decorators.csrf import ensure_csrf_cookie
from pyproj import Geod, Transformer
from pyproj.exceptions import ProjError
from redis.exceptions import RedisError
from shapely import box, prepare
from shapely.errors import GEOSException
from shapely.geometry import LineString, MultiPolygon, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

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
CACHE_ERRORS = (OSError, ValueError, TypeError, RedisError)
PROVIDER_PATHS = frozenset(
    {
        "/api/geocoding/suggestions/",
        "/api/geocoding/location/",
        "/api/routes/analyze/",
    }
)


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
    include_corridor: bool = False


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
        if request.path_info.startswith("/api/"):
            request.get_host()
        if request.path_info in PROVIDER_PATHS and request.headers.get("Sec-Fetch-Site") in {
            "same-site",
            "cross-site",
        }:
            return problem_response(
                ApiProblem(
                    403, "cross_origin_request", "Use the trip planner from its own origin."
                ),
                uuid4().hex,
            )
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


def health(request: HttpRequest) -> JsonResponse:
    request_id = uuid4().hex
    if request.method not in {"GET", "HEAD"}:
        return problem_response(
            ApiProblem(
                405, "method_not_allowed", "Use GET or HEAD for this endpoint.", allow="GET, HEAD"
            ),
            request_id,
        )
    return api_json({"status": "ok"}, request_id)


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


@ensure_csrf_cookie
def location_detail(request: HttpRequest) -> JsonResponse:
    request_id = uuid4().hex
    try:
        require_method(request, "GET")
        if len(request.META.get("QUERY_STRING", "")) > 2048:
            raise ApiProblem(413, "request_too_large", "The location query is too large.")
        if set(request.GET) not in ({"id"}, {"q"}) or any(
            len(values) != 1 for _, values in request.GET.lists()
        ):
            raise invalid_input({"origin": "Enter one address or select a suggestion."})
        origin = parse_location_input("origin", request.GET.get("id"), request.GET.get("q"))
        limit_request(request, "location-detail", 30)
        with HereClient() as here:
            candidate = here.location(origin)
        return api_json(
            {**candidate.suggestion(), "coordinates": candidate.coordinates}, request_id
        )
    except (ApiProblem, ProviderDataError, TooManyFieldsSent) as problem:
        return problem_response(problem, request_id)


def analyze(request: HttpRequest) -> JsonResponse:
    request_id = uuid4().hex
    try:
        require_method(request, "POST")
        trip = parse_trip(request)
        limit_request(request, "routing", 12)
        deadline = time.monotonic() + 12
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
        analyze_route_weather(result, trip.load_lb, deadline)
        if trip.include_corridor:
            add_weather_corridor(result, deadline)
        response = api_json(result, request_id)
        if len(response.content) > MAX_ANALYSIS_BYTES and result["corridor"] is not None:
            result["corridor"] = None
            corridor_warning(
                result, "corridor_too_large", "The forecast overlay exceeded the response budget."
            )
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
        "includeCorridor",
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
    corridor = request.POST.get("includeCorridor", "0")
    if corridor not in {"0", "1"}:
        raise invalid_input({"form": "The forecast corridor flag must be 0 or 1."})
    return TripInput(origin, destination, departure, Decimal(load), int(spacing), corridor == "1")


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


type QuotaPeriod = int | Literal["month"]

# Check every window before charging any of them. Keep the existing counter keys
# so a deploy or rollback leaves the current usage in place.
RESERVE_QUOTA = """
local units = tonumber(ARGV[1])
local wait = 0
local totals = {}
for i, key in ipairs(KEYS) do
    local total = tonumber(redis.call('GET', key) or '0') + units
    local remaining = tonumber(ARGV[2 * i + 1])
    totals[i] = total
    if total > tonumber(ARGV[2 * i]) then
        wait = math.max(wait, remaining)
    end
end
if wait > 0 then return wait end
for i, key in ipairs(KEYS) do
    redis.call('SET', key, totals[i], 'EX', tonumber(ARGV[2 * i + 1]) + 1)
end
return 0
"""
local_quota_lock = Lock()


def quota_window(period: QuotaPeriod, timestamp: float) -> tuple[str, int]:
    if period == "month":
        now = datetime.fromtimestamp(timestamp, UTC)
        next_month = (
            now.replace(day=1, hour=0, minute=0, second=0, microsecond=0) + timedelta(days=32)
        ).replace(day=1)
        return now.strftime("%Y-%m"), math.ceil(next_month.timestamp() - timestamp)
    window, elapsed = divmod(timestamp, period)
    return str(int(window)), math.ceil(period - elapsed)


def consume_quota(
    bucket: str, period: QuotaPeriod, limit: int, *, status: int, units: int = 1
) -> None:
    reserve_quota(bucket, {period: limit}, status=status, units=units)


def reserve_quota(
    bucket: str, limits: Mapping[QuotaPeriod, int], *, status: int, units: int = 1
) -> None:
    now = time.time()
    windows = []
    for period, limit in limits.items():
        window, remaining = quota_window(period, now)
        windows.append((f"{bucket}:{period}:{window}", limit, remaining))
    try:
        cache = caches["here_limits"]
        if isinstance(cache, RedisCache):
            keys = [cache.make_key(key) for key, _, _ in windows]
            arguments = [value for _, limit, remaining in windows for value in (limit, remaining)]
            retry_after = cache._cache.get_client(write=True).eval(
                RESERVE_QUOTA, len(keys), *keys, units, *arguments
            )
        else:
            with local_quota_lock:
                totals = [(cache.get(key, 0) + units, limit, ttl) for key, limit, ttl in windows]
                retry_after = max((ttl for total, limit, ttl in totals if total > limit), default=0)
                if not retry_after:
                    for (key, _, ttl), (total, _, _) in zip(windows, totals, strict=True):
                        cache.set(key, total, timeout=ttl + 1)
    except CACHE_ERRORS:
        raise ApiProblem(503, "rate_limit_unavailable", THROTTLED) from None
    if retry_after:
        code = "rate_limited" if status == 429 else "provider_budget_exhausted"
        raise ApiProblem(status, code, THROTTLED, retry_after=retry_after)


# HERE adapter. Upstream payloads and credentials stay inside this boundary.


class HereClient:
    def __init__(self) -> None:
        if not settings.HERE_LIVE_ENABLED or not settings.HERE_API_KEY:
            raise ApiProblem(503, "provider_not_configured", PROVIDER_UNAVAILABLE)
        if not settings.DEBUG and not quota_store_is_shared():
            raise ApiProblem(503, "provider_not_configured", PROVIDER_UNAVAILABLE)
        self.quotas: dict[QuotaPeriod, int] = {}
        for period, quota in settings.HERE_QUOTAS.items():
            if not isinstance(quota, str) or not re.fullmatch(r"[1-9][0-9]{0,8}", quota):
                raise ApiProblem(503, "provider_not_configured", PROVIDER_UNAVAILABLE)
            self.quotas[period] = int(quota)
        weight = settings.HERE_ROUTE_REQUEST_UNITS
        if not isinstance(weight, str) or not re.fullmatch(r"[1-9][0-9]{0,8}", weight):
            raise ApiProblem(503, "provider_not_configured", PROVIDER_UNAVAILABLE)
        self.route_request_units = int(weight)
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
        return self.location(location).coordinates

    def location(self, location: LocationInput) -> Candidate:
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
        cache = caches["here_limits"]
        units = self.route_request_units if endpoint == "routing" else 1
        for attempt in range(2):
            if self.deadline <= time.monotonic():
                break
            try:
                cooldown = cache.get("here:cooldown")
            except CACHE_ERRORS:
                raise ApiProblem(503, "rate_limit_unavailable", THROTTLED) from None
            if cooldown:
                raise ApiProblem(503, "provider_rate_limited", THROTTLED, retry_after=cooldown)
            # Keep one quarter of the longer windows available for lookups and routing.
            limits = (
                {
                    period: limit if period == 1 else max(1, limit * 3 // 4)
                    for period, limit in self.quotas.items()
                }
                if endpoint == "autocomplete"
                else self.quotas
            )
            reserve_quota("provider", limits, status=503, units=units)
            try:
                return self.read(endpoint, params)
            except ApiProblem as problem:
                if problem.code == "provider_rate_limited" and problem.retry_after is not None:
                    try:
                        cache.set("here:cooldown", problem.retry_after, timeout=problem.retry_after)
                    except CACHE_ERRORS:
                        pass
                raise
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
            limit = 4_194_304 if endpoint == "routing" else 262_144
            return object_value(read_provider_json(response, limit, self.deadline))


def read_provider_json(
    response: httpx.Response,
    limit: int,
    deadline: float,
    *,
    precise: bool = False,
) -> object:
    if (
        response.headers.get("content-encoding", "identity").lower() != "identity"
        or response.headers.get("content-type", "").partition(";")[0].strip().lower()
        != "application/json"
    ):
        raise ProviderDataError
    body = bytearray()
    for chunk in response.iter_raw():
        if deadline <= time.monotonic():
            raise httpx.ReadTimeout("Provider deadline exceeded.")
        if len(body) + len(chunk) > limit:
            raise ProviderDataError
        body.extend(chunk)
    try:
        if precise:
            return json.loads(body, parse_float=Decimal, parse_constant=Decimal)
        return json.loads(body)
    except (ValueError, RecursionError, ArithmeticError):
        raise ProviderDataError from None


def provider_retry_after(response: httpx.Response) -> int:
    value = response.headers.get("retry-after", "")
    return min(int(value), 300) if re.fullmatch(r"[1-9][0-9]{0,4}", value) else 30


def check_provider_status(response: httpx.Response) -> None:
    status = response.status_code
    if status == 200:
        return
    if status == 429:
        raise ApiProblem(
            503, "provider_rate_limited", THROTTLED, retry_after=provider_retry_after(response)
        )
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


def resolve_candidate(candidates: list[Candidate], field: str) -> Candidate:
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
        return best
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

    def interpolate(self, start: int, end: int, fraction: float) -> tuple[Coordinate, int]:
        if fraction <= 0:
            return self.points[start], start
        if fraction >= 1:
            return self.points[end], end
        start_m, end_m = self.cumulative_m[start], self.cumulative_m[end]
        target = start_m + fraction * (end_m - start_m)
        if target <= start_m:
            return self.points[start], start
        edge_end = bisect_left(self.cumulative_m, target, start + 1, end + 1)
        if target == self.cumulative_m[edge_end]:
            return self.points[edge_end], edge_end
        point = self.points[edge_end - 1]
        lng, lat, _ = GEOD.fwd(
            *point,
            self.bearings[edge_end - 1],
            target - self.cumulative_m[edge_end - 1],
        )
        return (lng, lat), edge_end - 1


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
    section_vertices: tuple[tuple[tuple[int, int], ...], ...]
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


def joined_geometry(
    sections: tuple[TimedSection, ...],
) -> tuple[tuple[tuple[Coordinate, ...], ...], tuple[tuple[tuple[int, int], ...], ...]]:
    lines: list[list[Coordinate]] = []
    section_vertices = []
    for section in sections:
        refs = []
        for lng, lat in section.geometry.points:
            point = (round(lng, 7), round(lat, 7))
            if not refs and (not lines or point != lines[-1][-1]):
                if lines and GEOD.inv(*lines[-1][-1], *point)[2] > 25:
                    raise ProviderDataError
                lines.append([point])
            elif point != lines[-1][-1]:
                lines[-1].append(point)
            refs.append((len(lines) - 1, len(lines[-1]) - 1))
        if refs[0] == refs[-1]:
            raise ProviderDataError
        section_vertices.append(tuple(refs))
    return tuple(tuple(line) for line in lines), tuple(section_vertices)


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
    geometry, section_vertices = joined_geometry(sections)
    return TimedRoute(
        sections,
        distance,
        departure,
        sections[-1].ends_at + alignment,
        geometry,
        section_vertices,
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


def checkpoint(
    distance: float,
    point: Coordinate,
    eta: datetime,
    quality: str,
    vertex: tuple[int, int],
    window: tuple[datetime, datetime] | None = None,
) -> dict:
    return {
        "distanceM": round(distance, 3),
        "coordinates": [round(value, 7) for value in point],
        "eta": iso_utc(eta),
        "etaQuality": quality,
        "geometryRef": {"line": vertex[0], "vertex": vertex[1]},
        "etaWindow": {"earliestAt": iso_utc(window[0]), "latestAt": iso_utc(window[1])}
        if window
        else None,
        "weather": None,
        "risk": None,
    }


def checkpoint_location(section: TimedSection, distance: float) -> tuple[Coordinate, int, datetime]:
    metres, seconds = 0.0, 0.0
    for span in section.spans:
        if span.distance_m > 0 and distance <= metres + span.distance_m + 1e-6:
            fraction = min(1.0, (distance - metres) / span.distance_m)
            point, vertex = section.geometry.interpolate(span.start, span.end, fraction)
            return (
                point,
                vertex,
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
    points = [
        checkpoint(
            0, first.geometry.points[0], route.departure, "scheduled", route.section_vertices[0][0]
        )
    ]
    section_index, preceding_m = 0, 0
    for target in distances[1:-1]:
        section = route.sections[section_index]
        while target > preceding_m + section.distance_m:
            preceding_m += section.distance_m
            section_index += 1
            section = route.sections[section_index]
        distance = target - preceding_m
        refs = route.section_vertices[section_index]
        if abs(distance - section.distance_m) < 1e-6:
            points.append(
                checkpoint(
                    target,
                    section.geometry.points[-1],
                    section.movement_arrival + alignment,
                    "scheduled",
                    refs[-1],
                )
            )
            continue
        point, vertex, eta = checkpoint_location(section, distance)
        window = None
        if section.quality == "section":
            window = (section.movement_departure + alignment, section.movement_arrival + alignment)
        points.append(
            checkpoint(target, point, eta + alignment, section.quality, refs[vertex], window)
        )
    points.append(
        checkpoint(
            route.distance_m,
            last.geometry.points[-1],
            route.arrival,
            "scheduled",
            route.section_vertices[-1][-1],
        )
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


# Hourly Open-Meteo forecasts

HOUR_S = 3600
DAY_S = 24 * HOUR_S
FORECAST_TTL_S = 3600
MAX_WEATHER_POINTS = 300
WEATHER_VARIABLES = "wind_speed_10m,rain,showers,snowfall"
WEATHER_BASE_URL = "https://api.open-meteo.com/v1"
WEATHER_UNITS = {"wind_speed_10m": "km/h", "rain": "mm", "showers": "mm", "snowfall": "cm"}
type ForecastPoint = tuple[float, float]


@dataclass(frozen=True, slots=True)
class HourWindow:
    start: int
    end: int

    def contains(self, other: "HourWindow") -> bool:
        return self.start <= other.start <= other.end <= self.end


@dataclass(frozen=True, slots=True)
class WeatherValues:
    wind_mph: Fraction | None = None
    rain_in_hr: Fraction | None = None
    snow_in_hr: Fraction | None = None

    @property
    def complete(self) -> bool:
        return all(
            valid_measure(value) for value in (self.wind_mph, self.rain_in_hr, self.snow_in_hr)
        )


@dataclass(frozen=True, slots=True)
class ForecastSeries:
    point: ForecastPoint
    requested: HourWindow
    retrieved_at: datetime
    hours: dict[int, WeatherValues]

    @property
    def expires_at(self) -> datetime:
        return self.retrieved_at + timedelta(seconds=FORECAST_TTL_S)

    def is_fresh(self, now: datetime) -> bool:
        return self.retrieved_at <= now < self.expires_at


@dataclass(frozen=True, slots=True)
class ForecastBatch:
    series: dict[ForecastPoint, ForecastSeries]
    failures: dict[ForecastPoint, str]


def utc_hours(start: datetime, end: datetime) -> HourWindow:
    start = start.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
    end = end.astimezone(UTC)
    last_hour = end.replace(minute=0, second=0, microsecond=0)
    return HourWindow(
        int(start.timestamp()), int(last_hour.timestamp()) + (HOUR_S if end != last_hour else 0)
    )


def weather_horizon(now: datetime) -> HourWindow:
    current_hour = utc_hours(now, now).start
    utc_midnight = current_hour // DAY_S * DAY_S
    return HourWindow(current_hour - HOUR_S, utc_midnight + 7 * DAY_S - HOUR_S)


def forecast_point(point: Coordinate) -> ForecastPoint:
    longitude, latitude = coordinate(*point)
    return round(longitude, 5) or 0.0, round(latitude, 5) or 0.0


def weather_key(point: ForecastPoint) -> str:
    # The schema version identifies the fixed provider, model, units, and normalization rules.
    site = f"{point[0]:.5f},{point[1]:.5f}"
    return f"open-meteo:v1:best-match:{hashlib.sha256(site.encode()).hexdigest()}"


def weather_setting(value: object, maximum: int) -> int:
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{0,8}", value):
        raise ApiProblem(503, "weather_not_configured", "Weather provider is unavailable.")
    number = int(value)
    if number > maximum:
        raise ApiProblem(503, "weather_not_configured", "Weather provider is unavailable.")
    return number


def cache_forecasts(
    points: list[ForecastPoint], window: HourWindow
) -> dict[ForecastPoint, ForecastSeries]:
    cache = caches["weather_forecasts"]
    keys = {point: weather_key(point) for point in points}
    try:
        records = cache.get_many(keys.values())
    except CACHE_ERRORS:
        return {}
    now = datetime.now(UTC)
    return {
        point: series
        for point, key in keys.items()
        if isinstance(series := records.get(key), ForecastSeries)
        and series.point == point
        and series.requested.contains(window)
        and series.is_fresh(now)
    }


def claim_forecast(point: ForecastPoint, window: HourWindow) -> bool:
    try:
        return caches["weather_forecasts"].add(
            f"{weather_key(point)}:fetch:{window.start}:{window.end}",
            1,
            timeout=15,
        )
    except CACHE_ERRORS:
        # Cache misses cost extra quota, but valid uncached forecasts still work.
        return True


def save_forecasts(batch: ForecastBatch) -> None:
    if not batch.series:
        return
    try:
        caches["weather_forecasts"].set_many(
            {weather_key(point): series for point, series in batch.series.items()},
            timeout=FORECAST_TTL_S,
        )
    except CACHE_ERRORS:
        return


def quota_store_is_shared() -> bool:
    return (
        settings.CACHES["here_limits"]["BACKEND"] == "django.core.cache.backends.redis.RedisCache"
    )


class OpenMeteo:
    def __init__(self, deadline: float) -> None:
        base_url = settings.OPEN_METEO_BASE_URL.rstrip("/")
        if (
            not settings.OPEN_METEO_LIVE_ENABLED
            or base_url != WEATHER_BASE_URL
            or (not settings.DEBUG and not quota_store_is_shared())
        ):
            raise ApiProblem(503, "weather_not_configured", "Weather provider is unavailable.")
        self.endpoint = f"{base_url}/forecast"
        self.deadline = deadline
        self.batch_size = weather_setting(settings.OPEN_METEO_BATCH_SIZE, 32)
        self.concurrency = weather_setting(settings.OPEN_METEO_CONCURRENCY, 3)
        self.quotas = {
            period: weather_setting(value, 999_999_999)
            for period, value in settings.OPEN_METEO_SITE_QUOTAS.items()
        }
        self.client = httpx.Client(
            follow_redirects=False,
            trust_env=False,
            headers={"Accept": "application/json", "Accept-Encoding": "identity"},
            limits=httpx.Limits(
                max_connections=self.concurrency, max_keepalive_connections=self.concurrency
            ),
        )

    def __enter__(self) -> "OpenMeteo":
        return self

    def __exit__(self, *args: object) -> None:
        self.client.close()

    def forecast(self, points: list[ForecastPoint], window: HourWindow) -> ForecastBatch:
        batches = [
            points[index : index + self.batch_size]
            for index in range(0, len(points), self.batch_size)
        ]
        series: dict[ForecastPoint, ForecastSeries] = {}
        failures: dict[ForecastPoint, str] = {}
        with ThreadPoolExecutor(max_workers=self.concurrency) as pool:
            for batch in pool.map(self.batch, batches, [window] * len(batches)):
                series.update(batch.series)
                failures.update(batch.failures)
        return ForecastBatch(series, failures)

    def batch(self, points: list[ForecastPoint], window: HourWindow) -> ForecastBatch:
        for attempt in range(2):
            try:
                if self.deadline <= time.monotonic():
                    raise httpx.ReadTimeout("Forecast deadline exceeded.")
                quota_cache = caches["here_limits"]
                if quota_cache.get("open-meteo:cooldown"):
                    return failed_forecasts(points, "weather_rate_limited")
                reserve_quota("open-meteo", self.quotas, status=503, units=len(points))
                payload = self.request(points, window)
                batch = normalize_forecast_batch(payload, points, window, datetime.now(UTC))
                save_forecasts(batch)
                return batch
            except httpx.ConnectTimeout:
                if attempt:
                    break
            except httpx.TimeoutException:
                break
            except ApiProblem as problem:
                if problem.retry_after and problem.code == "weather_rate_limited":
                    try:
                        quota_cache.set("open-meteo:cooldown", 1, timeout=problem.retry_after)
                    except CACHE_ERRORS:
                        pass
                code = (
                    "weather_quota_limited"
                    if problem.code == "provider_budget_exhausted"
                    else problem.code
                )
                return failed_forecasts(points, code)
            except ProviderDataError:
                return failed_forecasts(points, "weather_invalid_response")
            except (httpx.HTTPError, *CACHE_ERRORS):
                return failed_forecasts(points, "weather_unavailable")
        return failed_forecasts(points, "weather_timeout")

    def request(self, points: list[ForecastPoint], window: HourWindow) -> object:
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise httpx.ReadTimeout("Forecast deadline exceeded.")
        params = {
            "latitude": ",".join(f"{lat:.5f}" for _, lat in points),
            "longitude": ",".join(f"{lng:.5f}" for lng, _ in points),
            "hourly": WEATHER_VARIABLES,
            "timeformat": "unixtime",
            "timezone": "GMT",
            "wind_speed_unit": "kmh",
            "precipitation_unit": "mm",
            "start_hour": datetime.fromtimestamp(window.start, UTC).strftime("%Y-%m-%dT%H:%M"),
            "end_hour": datetime.fromtimestamp(window.end, UTC).strftime("%Y-%m-%dT%H:%M"),
        }
        with self.client.stream(
            "GET",
            self.endpoint,
            params=params,
            timeout=httpx.Timeout(min(3, remaining), connect=min(2, remaining)),
        ) as response:
            if response.status_code == 429:
                raise ApiProblem(
                    503,
                    "weather_rate_limited",
                    "Weather provider is busy.",
                    retry_after=provider_retry_after(response),
                )
            if response.status_code >= 500:
                raise ApiProblem(503, "weather_unavailable", "Weather provider is unavailable.")
            if response.status_code != 200:
                raise ProviderDataError
            return read_provider_json(response, 524_288, self.deadline, precise=True)


def failed_forecasts(points: list[ForecastPoint], code: str) -> ForecastBatch:
    return ForecastBatch({}, dict.fromkeys(points, code))


def load_forecasts(
    points: list[Coordinate],
    window: HourWindow,
    deadline: float,
    *,
    reference: datetime,
) -> ForecastBatch:
    if len(points) > MAX_WEATHER_POINTS * 2:
        raise ProviderDataError
    requested = list(dict.fromkeys(forecast_point(point) for point in points))
    if len(requested) > MAX_WEATHER_POINTS or not (
        window.start % HOUR_S == window.end % HOUR_S == 0
        and 0 <= window.end - window.start <= 7 * DAY_S
        and weather_horizon(reference).contains(window)
    ):
        raise ProviderDataError
    series = cache_forecasts(requested, window)
    missing = [point for point in requested if point not in series]
    if not missing:
        return ForecastBatch(series, {})
    try:
        with OpenMeteo(deadline) as provider:
            claimed = [point for point in missing if claim_forecast(point, window)]
            batch = provider.forecast(claimed, window)
    except ApiProblem as problem:
        batch = failed_forecasts(missing, problem.code)
    series.update(batch.series)
    missing = [point for point in missing if point not in series and point not in batch.failures]
    # A concurrent request may have published while our batches ran.
    series.update(cache_forecasts(missing, window))
    failures = {
        point: batch.failures.get(point, "weather_pending")
        for point in requested
        if point not in series
    }
    return ForecastBatch(series, failures)


def normalize_forecast_batch(
    payload: object,
    points: list[ForecastPoint],
    window: HourWindow,
    retrieved_at: datetime,
) -> ForecastBatch:
    rows = [payload] if isinstance(payload, dict) and len(points) == 1 else payload
    if not isinstance(rows, list) or len(rows) != len(points):
        raise ProviderDataError
    series, failures = {}, {}
    for point, row in zip(points, rows, strict=True):
        try:
            series[point] = normalize_forecast(row, point, window, retrieved_at)
        except ProviderDataError:
            failures[point] = "weather_invalid_response"
    return ForecastBatch(series, failures)


def provider_measure(value: object) -> Fraction | None:
    # Bound decimal exponent as well as magnitude before constructing a rational number.
    if type(value) is int and 0 <= value <= 1_000_000:
        return Fraction(value)
    if (
        isinstance(value, Decimal)
        and value.is_finite()
        and 0 <= value <= 1_000_000
        and value.as_tuple().exponent >= -12
    ):
        return Fraction(value)
    return None


def normalize_forecast(
    value: object,
    point: ForecastPoint,
    window: HourWindow,
    retrieved_at: datetime,
) -> ForecastSeries:
    payload = object_value(value)
    snapped = coordinate(
        float_weather_coordinate(payload.get("longitude")),
        float_weather_coordinate(payload.get("latitude")),
    )
    offset = payload.get("utc_offset_seconds")
    # The API returns grid-cell coordinates, so check plausible proximity rather than equality.
    if GEOD.inv(*point, *snapped)[2] > 75_000 or (
        payload.get("timezone") not in ("GMT", "UTC") or type(offset) is not int or offset != 0
    ):
        raise ProviderDataError
    hourly = object_value(payload.get("hourly"))
    units = object_value(payload.get("hourly_units"))
    times = hourly.get("time")
    if (
        not isinstance(times, list)
        or len(times) > (window.end - window.start) // HOUR_S + 1
        or units.get("time") != "unixtime"
    ):
        raise ProviderDataError
    if (
        any(
            type(hour) is not int or hour % HOUR_S or not window.start <= hour <= window.end
            for hour in times
        )
        or sorted(set(times)) != times
    ):
        raise ProviderDataError
    columns = []
    for name, unit in WEATHER_UNITS.items():
        column = hourly.get(name)
        if not isinstance(column, list) or len(column) != len(times) or units.get(name) != unit:
            raise ProviderDataError
        columns.append(column)
    hours = {
        hour: convert_weather(wind, rain, showers, snow)
        for hour, wind, rain, showers, snow in zip(times, *columns, strict=True)
    }
    return ForecastSeries(point, window, retrieved_at, hours)


def float_weather_coordinate(value: object) -> object:
    if isinstance(value, Decimal) and value.is_finite() and abs(value) <= 180:
        return float(value)
    return value


def convert_weather(wind: object, rain: object, showers: object, snow: object) -> WeatherValues:
    wind, rain, showers, snow = (provider_measure(value) for value in (wind, rain, showers, snow))
    return WeatherValues(
        wind / Fraction("1.609344") if wind is not None else None,
        (rain + showers) / Fraction("25.4") if rain is not None and showers is not None else None,
        snow / Fraction("2.54") if snow is not None else None,
    )


def weather_at(series: ForecastSeries, eta: datetime) -> WeatherValues:
    window = utc_hours(eta, eta)
    later = series.hours.get(window.end, WeatherValues())
    if window.start == window.end:
        return later
    earlier = series.hours.get(window.start, WeatherValues())
    wind = None
    if earlier.wind_mph is not None and later.wind_mph is not None:
        elapsed = eta - datetime.fromtimestamp(window.start, UTC)
        fraction = Fraction(elapsed // timedelta(microseconds=1), HOUR_S * 1_000_000)
        wind = earlier.wind_mph + (later.wind_mph - earlier.wind_mph) * fraction
    # Rain and snowfall are accumulations over (end - 1 hour, end].
    return WeatherValues(wind, later.rain_in_hr, later.snow_in_hr)


# Risk classification, checkpoint matching and route recommendation


class Risk(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def slug(self) -> str:
        return self.name.lower()


@dataclass(frozen=True, slots=True)
class RiskAssessment:
    risk: Risk | None
    observed: Risk | None
    factors: tuple[tuple[str, Risk], ...]


def valid_measure(value: Fraction | None) -> bool:
    return isinstance(value, Fraction) and value >= 0


def precipitation_risk(amount: Fraction, thresholds: tuple[Fraction, ...], cutoff: int) -> Risk:
    return Risk.NO_TRAVEL if amount > cutoff else Risk(bisect_right(thresholds, amount))


RAIN_THRESHOLDS = tuple(map(Fraction, ("0.10", "0.25", "0.50")))
SNOW_THRESHOLDS = tuple(map(Fraction, ("0.5", "1.0", "2.0")))


def classify_risk(values: WeatherValues, load_lb: Decimal) -> RiskAssessment:
    factors = []
    wind, rain, snow = values.wind_mph, values.rain_in_hr, values.snow_in_hr
    if valid_measure(wind):
        wind_risk = Risk(sum(wind >= threshold for threshold in (25, 35, 45, 55)))
        factors.append(("wind", wind_risk))
        if wind_risk == Risk.SEVERE and load_lb > 30_000:
            factors.append(("wind_load_above_30000", Risk.NO_TRAVEL))
        elif wind_risk == Risk.HIGH and load_lb > 40_000:
            factors.append(("wind_load_above_40000", Risk.SEVERE))
    if valid_measure(rain):
        factors.append(("rain", precipitation_risk(rain, RAIN_THRESHOLDS, 1)))
    if valid_measure(snow):
        factors.append(("snow", precipitation_risk(snow, SNOW_THRESHOLDS, 3)))
    observed = max((risk for _, risk in factors), default=None)
    complete = len({name for name, _ in factors} & {"wind", "rain", "snow"}) == 3
    return RiskAssessment(
        observed if complete or observed == Risk.NO_TRAVEL else None, observed, tuple(factors)
    )


RISK_FACTOR_LABELS = {
    "wind": "wind speed",
    "rain": "rainfall including showers",
    "snow": "snowfall",
    "wind_load_above_30000": "wind with cargo over 30,000 lb",
    "wind_load_above_40000": "wind with cargo over 40,000 lb",
}
WEATHER_MESSAGES = {
    "weather_partial": "Some forecast measurements are missing for this arrival.",
    "weather_missing": "Forecast measurements are missing for this arrival.",
    "weather_outside_window": "The arrival is outside the supported forecast window.",
    "weather_eta_unreliable": "Arrival timing is too uncertain for a dependable forecast match.",
    "weather_stale": "The forecast has expired.",
    "weather_not_configured": "Weather forecasts are unavailable in this environment.",
    "weather_rate_limited": "The forecast provider is temporarily rate limited.",
    "weather_quota_limited": "The application forecast budget is temporarily exhausted.",
    "weather_invalid_response": "The forecast provider returned incomplete or invalid data.",
    "weather_unavailable": "Weather forecasts are temporarily unavailable.",
    "weather_timeout": "The forecast request timed out.",
    "weather_pending": "A forecast for this location is already being retrieved.",
    "rate_limit_unavailable": "The forecast quota service is unavailable.",
}


@dataclass(frozen=True, slots=True)
class CheckpointTiming:
    point: ForecastPoint
    eta: datetime
    hours: HourWindow
    uncertainty: tuple[datetime, datetime] | None = None
    issue: str | None = None


def checkpoint_timing(checkpoint: dict, horizon: HourWindow) -> CheckpointTiming:
    point = forecast_point(tuple(checkpoint["coordinates"]))
    eta = parse_utc(checkpoint["eta"])
    if eta is None:
        raise ProviderDataError
    hours = utc_hours(eta, eta)
    uncertainty = None
    if checkpoint["etaQuality"] == "section":
        window = checkpoint.get("etaWindow") or {}
        earliest, latest = parse_utc(window.get("earliestAt")), parse_utc(window.get("latestAt"))
        if (
            earliest is None
            or latest is None
            or not earliest <= eta <= latest
            or utc_hours(earliest, earliest).end != utc_hours(latest, latest).end
        ):
            return CheckpointTiming(point, eta, hours, issue="weather_eta_unreliable")
        uncertainty = (earliest, latest)
        hours = utc_hours(earliest, latest)
    issue = None if horizon.contains(hours) else "weather_outside_window"
    return CheckpointTiming(point, eta, hours, uncertainty, issue)


@dataclass(frozen=True, slots=True)
class CheckpointWeather:
    values: WeatherValues
    assessment: RiskAssessment
    issue: str | None = None
    forecast: ForecastSeries | None = None


def evaluate_checkpoint(
    timing: CheckpointTiming,
    batch: ForecastBatch,
    load: Decimal,
    now: datetime,
) -> CheckpointWeather:
    issue = timing.issue or batch.failures.get(timing.point)
    series = batch.series.get(timing.point)
    values = WeatherValues()
    if issue is None:
        if series is None:
            issue = "weather_missing"
        elif not series.is_fresh(now):
            issue = "weather_stale"
        else:
            values = weather_at(series, timing.eta)
            if timing.uncertainty:
                bounds = [weather_at(series, time) for time in timing.uncertainty]
                if not all(value.complete for value in bounds):
                    issue = "weather_missing"
                elif classify_risk(bounds[0], load).risk != classify_risk(bounds[1], load).risk:
                    issue = "weather_eta_unreliable"
                if issue:
                    values = WeatherValues()
            if issue is None and not values.complete:
                issue = (
                    "weather_partial"
                    if any(
                        value is not None
                        for value in (values.wind_mph, values.rain_in_hr, values.snow_in_hr)
                    )
                    else "weather_missing"
                )
    return CheckpointWeather(values, classify_risk(values, load), issue, series)


def risk_explanation(result: CheckpointWeather) -> str:
    risk = result.assessment.risk
    issue = WEATHER_MESSAGES.get(result.issue, "")
    if risk is None:
        return issue or "Weather risk could not be evaluated."
    if risk == Risk.LOW:
        return "Wind, rain, and snowfall are below the Moderate thresholds."
    drivers = [
        RISK_FACTOR_LABELS[name] for name, level in result.assessment.factors if level == risk
    ]
    conditions = ", ".join(drivers)
    name = risk.name.replace("_", " ").title()
    return " ".join(part for part in (f"{name} triggered by {conditions}.", issue) if part)


def weather_json(result: CheckpointWeather, eta: datetime, now: datetime) -> dict:
    values = result.values
    forecast = result.forecast if result.forecast and result.forecast.is_fresh(now) else None
    return {
        "available": result.issue is None,
        "status": result.issue or "available",
        "windMph": float(values.wind_mph) if values.wind_mph is not None else None,
        "rainInPerHour": float(values.rain_in_hr) if values.rain_in_hr is not None else None,
        "snowInPerHour": float(values.snow_in_hr) if values.snow_in_hr is not None else None,
        "precipitationPeriodEndAt": iso_utc(datetime.fromtimestamp(utc_hours(eta, eta).end, UTC)),
        "retrievedAt": iso_utc(forecast.retrieved_at) if forecast else None,
        "expiresAt": iso_utc(forecast.expires_at) if forecast else None,
    }


@dataclass(frozen=True, slots=True)
class RankedRoute:
    id: str
    position: int
    severe_mm: int
    high_mm: int
    average: Fraction | None
    duration_s: float
    exclusions: tuple[str, ...]

    def rank(self) -> tuple[int, int, Fraction, float]:
        if self.average is None:
            raise ValueError("Cannot rank a route with incomplete coverage.")
        return self.severe_mm, self.high_mm, self.average, self.duration_s


def weather_mileage(
    checkpoints: list[dict],
    results: list[CheckpointWeather],
) -> tuple[dict[Risk | None, int], list[dict]]:
    totals: dict[Risk | None, int] = dict.fromkeys([*Risk, None], 0)
    millimetres = [int(Decimal(str(point["distanceM"])) * 1000) for point in checkpoints]
    segments = []
    for index, (start, end, first, second) in enumerate(
        zip(
            millimetres[:-1],
            millimetres[1:],
            results[:-1],
            results[1:],
            strict=True,
        )
    ):
        first_risk, second_risk = first.assessment.risk, second.assessment.risk
        risk = None
        if Risk.NO_TRAVEL in (first_risk, second_risk):
            risk = Risk.NO_TRAVEL
        elif first_risk is not None and second_risk is not None:
            risk = max(first_risk, second_risk)
        totals[risk] += end - start
        segments.append(
            {
                "fromCheckpoint": index,
                "toCheckpoint": index + 1,
                "distanceM": (end - start) / 1000,
                "risk": risk.slug if risk is not None else "unknown",
            }
        )
    return totals, segments


def assess_route(
    route: dict,
    position: int,
    timings: list[CheckpointTiming],
    batch: ForecastBatch,
    load: Decimal,
    now: datetime,
) -> RankedRoute:
    checkpoints = route["checkpoints"]
    results = [evaluate_checkpoint(timing, batch, load, now) for timing in timings]
    for point, timing, result in zip(checkpoints, timings, results, strict=True):
        assessment = result.assessment
        point["weather"] = weather_json(result, timing.eta, now)
        point["risk"] = assessment.risk.slug if assessment.risk is not None else "unknown"
        point["riskExplanation"] = risk_explanation(result)
        point["riskFactors"] = [
            {"condition": name, "risk": risk.slug} for name, risk in assessment.factors
        ]
    totals, route["riskSegments"] = weather_mileage(checkpoints, results)
    total_mm = route["distanceM"] * 1000
    unknown = totals[None]
    average = None if unknown else Fraction(sum(totals[risk] * risk for risk in Risk), total_mm)
    maximum = max(
        (value.assessment.risk for value in results if value.assessment.risk is not None),
        default=None,
    )
    issues = sorted({value.issue for value in results if value.issue})
    retrieved = [
        point["weather"]["retrievedAt"] for point in checkpoints if point["weather"]["retrievedAt"]
    ]
    expires = [
        point["weather"]["expiresAt"] for point in checkpoints if point["weather"]["expiresAt"]
    ]
    route["riskSummary"] = {
        "lowM": totals[Risk.LOW] / 1000,
        "moderateM": totals[Risk.MODERATE] / 1000,
        "highM": totals[Risk.HIGH] / 1000,
        "severeM": totals[Risk.SEVERE] / 1000,
        "noTravelM": totals[Risk.NO_TRAVEL] / 1000,
        "unknownM": unknown / 1000,
        "milesByRisk": {
            risk.slug if risk is not None else "unknown": distance / 1_609_344
            for risk, distance in totals.items()
        },
        "averageRisk": float(average) if average is not None else None,
        "maximumRisk": maximum.slug if maximum is not None else "unknown",
        "weatherCoveragePercent": 100 * (total_mm - unknown) / total_mm,
        "forecastRetrievedAt": min(retrieved, default=None),
        "forecastExpiresAt": min(expires, default=None),
        "weatherIssues": issues,
    }
    exclusions = []
    if "critical_routing_notice" in route["eligibility"]["reasons"]:
        exclusions.append("critical_routing_notice")
    if maximum == Risk.NO_TRAVEL:
        exclusions.append("no_travel")
    if unknown:
        exclusions.append("insufficient_weather_coverage")
    if "weather_eta_unreliable" in issues:
        exclusions.append("unreliable_eta")
    route["eligibility"] = {"eligible": not exclusions, "reasons": exclusions}
    return RankedRoute(
        route["id"],
        position,
        totals[Risk.SEVERE],
        totals[Risk.HIGH],
        average,
        route["durationS"],
        tuple(exclusions),
    )


EXCLUSION_LABELS = {
    "critical_routing_notice": "critical truck restrictions",
    "no_travel": "No Travel conditions",
    "insufficient_weather_coverage": "incomplete weather coverage",
    "unreliable_eta": "unreliable checkpoint timing",
}


def rank_difference(winner: RankedRoute, runner_up: RankedRoute) -> tuple[str, str]:
    left, right = winner.rank(), runner_up.rank()
    for index, (first, second) in enumerate(zip(left, right, strict=True)):
        if first == second:
            continue
        difference = second - first
        if index < 2:
            band = "Severe" if index == 0 else "High-risk"
            miles = format_difference(difference / 1_609_344, 1)
            code = "fewest_severe_miles" if index == 0 else "fewest_high_miles"
            return code, f"{miles} fewer {band} miles"
        if index == 2:
            return (
                "lowest_average_risk",
                f"an average risk score {format_difference(difference, 2)} lower",
            )
        return (
            "shortest_travel_time",
            f"{format_difference(difference / 60, 1)} minutes less travel time",
        )
    return "provider_order_tie", ""


def format_difference(value: float | Fraction, decimals: int) -> str:
    shown = f"{float(value):.{decimals}f}"
    return shown if float(shown) else f"less than {10**-decimals:g}"


def recommend_route(routes: list[RankedRoute]) -> dict:
    eligible = sorted((route for route in routes if not route.exclusions), key=RankedRoute.rank)
    if not eligible:
        reasons = dict.fromkeys(reason for route in routes for reason in route.exclusions)
        causes = ", ".join(EXCLUSION_LABELS[reason] for reason in reasons)
        explanation = f" Exclusions include {causes}." if causes else ""
        return {
            "routeId": None,
            "reason": "no_eligible_routes",
            "explanation": f"No route meets the recommendation criteria.{explanation}",
        }
    winner = eligible[0]
    label = f"Route {winner.position}"
    if len(eligible) == 1:
        return {
            "routeId": winner.id,
            "reason": "only_eligible_route",
            "explanation": f"{label} is the only option that meets the recommendation criteria.",
        }
    runner_up = eligible[1]
    other_label = f"Route {runner_up.position}"
    reason, difference = rank_difference(winner, runner_up)
    if not difference:
        explanation = (
            f"{label} and {other_label} tie on all ranking criteria. Provider order breaks the tie."
        )
    else:
        explanation = f"{label} has {difference} than {other_label}."
        if winner.duration_s > runner_up.duration_s:
            minutes = format_difference((winner.duration_s - runner_up.duration_s) / 60, 1)
            explanation = f"{explanation[:-1]}, despite adding {minutes} minutes."
    return {"routeId": winner.id, "reason": reason, "explanation": explanation}


def analyze_route_weather(result: dict, load_lb: Decimal, deadline: float) -> None:
    routes = result["routes"]
    if any(len(route["checkpoints"]) > MAX_CHECKPOINTS for route in routes):
        raise ProviderDataError
    now = datetime.now(UTC)
    horizon = weather_horizon(now)
    timings = [
        [checkpoint_timing(point, horizon) for point in route["checkpoints"]] for route in routes
    ]
    wanted = [timing for trip in timings for timing in trip if timing.issue is None]
    batch = ForecastBatch({}, {})
    if wanted:
        window = HourWindow(
            min(timing.hours.start for timing in wanted), max(timing.hours.end for timing in wanted)
        )
        batch = load_forecasts([timing.point for timing in wanted], window, deadline, reference=now)
    now = datetime.now(UTC)
    ranked = [
        assess_route(route, index, times, batch, load_lb, now)
        for index, (route, times) in enumerate(zip(routes, timings, strict=True), 1)
    ]
    summary = [route["riskSummary"] for route in routes]
    result["generatedAt"] = iso_utc(now)
    result["expiresAt"] = min(
        (route["forecastExpiresAt"] for route in summary if route["forecastExpiresAt"]),
        default=None,
    )
    result["recommendation"] = recommend_route(ranked)
    issues = sorted({issue for route in summary for issue in route["weatherIssues"]})
    result["warnings"].extend(
        {"code": issue, "message": WEATHER_MESSAGES[issue]} for issue in issues
    )


# Corridor forecasts use a shared grid across every alternative.

CORRIDOR_RADIUS_M = 22_000
CORRIDOR_INITIAL_SPACING_M = 24_000
MAX_CORRIDOR_SITES = 96
CORRIDOR_TIMELINE_HOURS = 48
TO_MERCATOR = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
FROM_MERCATOR = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)


@dataclass(frozen=True, slots=True)
class CorridorGrid:
    bounds: tuple[float, float, float, float]
    columns: int
    rows: int
    spacing_km: float
    sites: tuple[ForecastPoint, ...]
    cells: tuple[tuple[int, int, int, int, int, int], ...]
    mask: tuple[tuple[Coordinate, ...], ...]


def corridor_routes(routes: list[dict]) -> list[tuple[Coordinate, ...]]:
    lines: dict[tuple[Coordinate, ...], None] = {}
    for route in routes:
        geometry = route["geometry"]
        coordinates = geometry["coordinates"]
        parts = [coordinates] if geometry["type"] == "LineString" else coordinates
        for line in parts:
            lines[tuple(tuple(point) for point in line)] = None
    return list(lines)


def build_corridor_grid(routes: list[dict], budget: int) -> CorridorGrid | None:
    lines = corridor_routes(routes)
    if not lines or budget < 4:
        return None
    min_lon, min_lat, max_lon, max_lat = (
        min(point[0] for line in lines for point in line),
        min(point[1] for line in lines for point in line),
        max(point[0] for line in lines for point in line),
        max(point[1] for line in lines for point in line),
    )
    if max_lon - min_lon >= 180 or max(abs(min_lat), abs(max_lat)) >= 83:
        return None
    # Mercator's local scale keeps the physical sampling distances comparable across latitudes.
    scale = 1 / math.cos(math.radians((min_lat + max_lat) / 2))
    strips = []
    for line in lines:
        longitude, latitude = zip(*line, strict=True)
        x, y = TO_MERCATOR.transform(longitude, latitude, errcheck=True)
        shape = LineString(zip(x, y, strict=True)).simplify(1200 * scale)
        strips.append(shape.buffer(CORRIDOR_RADIUS_M * scale))
    ribbon = unary_union(strips)
    if ribbon.is_empty:
        return None
    prepare(ribbon)

    step = CORRIDOR_INITIAL_SPACING_M * scale
    for _ in range(8):
        grid = sample_corridor_cells(ribbon, step, budget, scale)
        if grid:
            return grid
        step *= 1.35
    return None


def sample_corridor_cells(
    ribbon: BaseGeometry, step: float, budget: int, scale: float
) -> CorridorGrid | None:
    left, bottom, right, top = ribbon.bounds
    west, south = math.floor(left / step), math.floor(bottom / step)
    east, north = math.ceil(right / step), math.ceil(top / step)
    columns, rows = east - west, north - south
    if columns * rows > 3600 or not columns or not rows:
        return None
    indices: dict[tuple[int, int], int] = {}
    cells = []
    for row in range(rows):
        y = north - 1 - row
        for column in range(columns):
            x = west + column
            if not ribbon.intersects(box(x * step, y * step, (x + 1) * step, (y + 1) * step)):
                continue
            corners = ((x, y + 1), (x + 1, y + 1), (x, y), (x + 1, y))
            nw, ne, sw, se = (indices.setdefault(point, len(indices)) for point in corners)
            if len(indices) > budget:
                return None
            cells.append((column, row, nw, ne, sw, se))
    minimum = FROM_MERCATOR.transform(west * step, south * step, errcheck=True)
    maximum = FROM_MERCATOR.transform(east * step, north * step, errcheck=True)
    if minimum[0] >= maximum[0] or maximum[0] - minimum[0] >= 180:
        return None
    sites = tuple(
        forecast_point(FROM_MERCATOR.transform(x * step, y * step, errcheck=True))
        for x, y in indices
    )
    mask = corridor_mask(ribbon, west, north, step, scale)
    return CorridorGrid(
        (*minimum, *maximum),
        columns,
        rows,
        step / scale / 1000,
        sites,
        tuple(cells),
        mask,
    )


def corridor_mask(
    ribbon: BaseGeometry,
    west: int,
    north: int,
    step: float,
    scale: float,
) -> tuple[tuple[Coordinate, ...], ...]:
    shape = ribbon.simplify(1200 * scale)
    polygons = shape.geoms if isinstance(shape, MultiPolygon) else (shape,)
    return tuple(
        tuple((round(x / step - west, 3), round(north - y / step, 3)) for x, y in ring.coords)
        for polygon in polygons
        if isinstance(polygon, Polygon)
        for ring in (polygon.exterior, *polygon.interiors)
    )


def corridor_warning(result: dict, code: str, message: str) -> None:
    result["warnings"].append({"code": code, "message": message})


def add_weather_corridor(result: dict, deadline: float) -> None:
    reserved = {
        forecast_point(tuple(point["coordinates"]))
        for route in result["routes"]
        for point in route["checkpoints"]
    }
    remaining = min(MAX_CORRIDOR_SITES, MAX_WEATHER_POINTS - len(reserved))
    if time.monotonic() >= deadline:
        corridor_warning(
            result, "corridor_timeout", "The forecast overlay ran out of request time."
        )
        return
    try:
        grid = build_corridor_grid(result["routes"], remaining)
    except (GEOSException, ProjError, ProviderDataError):
        grid = None
    if grid is None:
        corridor_warning(
            result,
            "corridor_unavailable",
            "A forecast corridor could not be sampled for this trip.",
        )
        return

    now = datetime.now(UTC)
    start = utc_hours(now, now).start
    window = HourWindow(start, start + CORRIDOR_TIMELINE_HOURS * HOUR_S)
    forecasts = load_forecasts(list(grid.sites), window, deadline, reference=now)
    retrieved_at = datetime.now(UTC)
    fresh = {
        point: series for point, series in forecasts.series.items() if series.is_fresh(retrieved_at)
    }
    result["corridor"] = {
        "anchorAt": iso_utc(datetime.fromtimestamp(start, UTC)),
        "expiresAt": min((iso_utc(series.expires_at) for series in fresh.values()), default=None),
        "grid": {
            "bounds": grid.bounds,
            "columns": grid.columns,
            "rows": grid.rows,
            "spacingKm": round(grid.spacing_km, 1),
            "cells": grid.cells,
            "mask": grid.mask,
        },
        "siteCount": len(grid.sites),
        "frames": corridor_frames(grid.sites, fresh, start),
    }
    if len(fresh) < len(grid.sites):
        corridor_warning(
            result, "corridor_partial", "Some corridor forecast locations are unavailable."
        )


def corridor_frames(
    sites: tuple[ForecastPoint, ...],
    forecasts: dict[ForecastPoint, ForecastSeries],
    start: int,
) -> list[dict[str, list[float | None]]]:
    missing = WeatherValues()
    series = [forecasts[point].hours if point in forecasts else {} for point in sites]
    frames = []
    for hour in range(start, start + (CORRIDOR_TIMELINE_HOURS + 1) * HOUR_S, HOUR_S):
        values_at_hour = [values.get(hour, missing) for values in series]
        frames.append(
            {
                "wind": [overlay_value(values.wind_mph, 1) for values in values_at_hour],
                "rain": [overlay_value(values.rain_in_hr, 3) for values in values_at_hour],
                "snow": [overlay_value(values.snow_in_hr, 3) for values in values_at_hour],
            }
        )
    return frames


def overlay_value(value: Fraction | None, decimals: int) -> float | None:
    return round(float(value), decimals) if value is not None else None
