import gzip
import json
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import httpx
import pytest
import respx
from django.core.cache import caches
from django.test import Client, override_settings
from test_routing import BEND, section

from spotter import views

SUGGESTIONS = "/api/geocoding/suggestions/"
ANALYSIS = "/api/routes/analyze/"
FAKE_AUTH = "unit-test-provider-token"
FORM_TYPE = "application/x-www-form-urlencoded"


@pytest.fixture(autouse=True)
def offline(settings):
    settings.DEBUG = True
    settings.HERE_LIVE_ENABLED = True
    settings.HERE_API_KEY = FAKE_AUTH
    settings.HERE_QUOTAS = {1: "100", 60: "100", 86400: "100"}
    settings.OPEN_METEO_LIVE_ENABLED = False
    caches["here_limits"].clear()
    caches["weather_forecasts"].clear()
    with respx.mock(assert_all_mocked=True) as router:
        yield router
    caches["here_limits"].clear()


@pytest.fixture
def attributes():
    return {
        "originAddress": "Example City",
        "destinationAddress": "12345",
        "departureAt": (datetime.now(UTC) + timedelta(hours=1)).isoformat(timespec="seconds"),
        "loadLb": "41000.125",
        "spacingMiles": "10",
    }


def provider(offline, endpoint, payload, *, status=200, headers=None):
    return offline.get(views.HERE_ENDPOINTS[endpoint]).mock(
        side_effect=lambda request: reply(payload, status=status, headers=headers)
    )


def reply(payload, *, status=200, headers=None):
    raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
    return httpx.Response(
        status,
        stream=httpx.ByteStream(raw),
        headers={"Content-Type": "application/json", **(headers or {})},
    )


def location(location_id, coordinates, *, label="Example City", country="USA", score=1):
    return {
        "id": location_id,
        "title": label,
        "address": {"countryCode": country, "label": label},
        "position": {"lat": coordinates[1], "lng": coordinates[0]},
        "scoring": {"queryScore": score},
    }


def geocode_pair(offline, origin=BEND[0], destination=BEND[-1]):
    def response(request):
        assert request.url.params["in"] == "countryCode:USA"
        if request.url.params["q"] == "12345":
            return reply({"items": [location("here:example:dest", destination, label="12345")]})
        return reply({"items": [location("here:example:src", origin)]})

    return offline.get(views.HERE_ENDPOINTS["geocode"]).mock(side_effect=response)


def post(client, values, **kwargs):
    payload = urlencode(values, doseq=True)
    return client.post(ANALYSIS, payload, content_type=FORM_TYPE, **kwargs)


def error(response, status, code):
    assert response.status_code == status
    body = response.json()["error"]
    assert body["code"] == code
    assert response["X-Request-ID"] == body["requestId"]
    assert response["Cache-Control"] == "no-store"
    assert FAKE_AUTH not in response.content.decode()
    return body


def options(attributes, count):
    departure = datetime.fromisoformat(attributes["departureAt"])
    routes = []
    for index in range(count):
        points = [BEND[0], (BEND[1][0] + 0.01 * index, BEND[1][1]), BEND[-1]]
        routes.append({"id": f"test:{index}", "sections": [section(points, departure)]})
    return routes


@pytest.mark.parametrize("query", ["1600 Penns", "Example City", "12345"])
def test_suggestions_return_ids_and_labels_without_provider_payload(client, offline, query):
    entry = {"id": "here:test:12", "title": "Example Address", "internalData": FAKE_AUTH}
    upstream = provider(offline, "autocomplete", {"items": [entry]})
    response = client.get(SUGGESTIONS, {"q": query})
    assert response.status_code == 200
    assert response.json() == {"suggestions": [{"id": "here:test:12", "label": "Example Address"}]}
    assert upstream.calls.last.request.url.params["q"] == query
    assert "csrftoken" in response.cookies
    assert response["Referrer-Policy"] == "no-referrer"


def test_no_suggestions_is_a_successful_empty_response(client, offline):
    provider(offline, "autocomplete", {"items": []})
    assert client.get(SUGGESTIONS, {"q": "zzznomatch"}).json() == {"suggestions": []}


@pytest.mark.parametrize("query", ["", "a", "  ", "!!!", "x" * 129, "hi\tthere", "Query\ufffd"])
def test_invalid_suggestion_input_never_hits_provider(client, offline, query):
    error(client.get(SUGGESTIONS, {"q": query}), 400, "invalid_input")
    assert not offline.calls


def test_duplicate_extra_and_oversized_query_fields(client, offline):
    for args in ("q=Place&q=Other", "q=Place&another=value", ""):
        error(client.get(SUGGESTIONS + "?" + args), 400, "invalid_input")
    error(client.get(SUGGESTIONS, {"q": "x" * 3000}), 413, "request_too_large")
    error(
        client.get(SUGGESTIONS + "?" + urlencode({str(i): "a" for i in range(17)})),
        413,
        "request_too_large",
    )
    assert not offline.calls


def test_method_allow_headers(client, offline):
    assert client.get(ANALYSIS).headers["Allow"] == "POST"
    assert client.post(SUGGESTIONS).headers["Allow"] == "GET"
    assert not offline.calls


@pytest.mark.parametrize("count", [1, 2, 3])
def test_analyze_returns_exactly_the_real_routes(client, offline, attributes, count):
    geocode = geocode_pair(offline)
    upstream = provider(offline, "routing", {"routes": options(attributes, count)})
    response = post(client, attributes)
    assert response.status_code == 200, response.content
    data = response.json()
    assert data["requestedRouteCount"] == 3
    assert len(data["routes"]) == count
    assert [route["id"] for route in data["routes"]] == [f"route-{i + 1}" for i in range(count)]
    assert data["expiresAt"] is data["corridor"] is None
    assert data["recommendation"]["reason"] == "no_eligible_routes"
    assert all(route["riskSummary"]["weatherCoveragePercent"] == 0 for route in data["routes"])
    assert all(not route["eligibility"]["eligible"] for route in data["routes"])
    assert any(item["code"] == "fewer_routes_available" for item in data["warnings"]) == (count < 3)
    assert geocode.call_count == 2
    query = upstream.calls.last.request.url.params
    assert query["transportMode"] == "truck"
    assert query["alternatives"] == "2"
    assert query["return"] == "polyline,summary,travelSummary"
    assert "duration" in query["spans"]
    assert "Z" == query["departureTime"][-1]
    assert not any(key.startswith("truck[") or "weight" in key.lower() for key in query)
    assert FAKE_AUTH not in response.content.decode()


def test_autocomplete_followed_by_lookup_uses_road_access_point(client, offline, attributes):
    origin_id = "here:test:1"
    suggestion = {"id": origin_id, "title": "Example City"}
    provider(offline, "autocomplete", {"items": [suggestion]})
    selected = client.get(SUGGESTIONS, {"q": "Example"}).json()["suggestions"][0]
    origin = location(origin_id, (-83.902, 40.003))
    origin["access"] = [{"lat": BEND[0][1], "lng": BEND[0][0]}]
    lookup = provider(offline, "lookup", origin)
    upstream = provider(offline, "routing", {"routes": options(attributes, 1)})
    geocode_pair(offline)
    attributes.pop("originAddress")
    response = post(client, {**attributes, "originId": selected["id"]})
    assert response.status_code == 200, response.content
    assert lookup.calls.last.request.url.params["id"] == origin_id
    assert upstream.calls.last.request.url.params["origin"] == "40.0000000,-83.9000000"


def test_csrf_cookie_header_origin_and_content_limits(client, offline, attributes):
    protected = Client(enforce_csrf_checks=True)
    provider(offline, "autocomplete", {"items": []})
    protected.get(SUGGESTIONS, {"q": "Example"})
    error(post(protected, attributes), 403, "csrf_failed")
    token = protected.cookies["csrftoken"].value
    error(
        post(protected, attributes, HTTP_X_CSRFTOKEN=token, HTTP_ORIGIN="https://bad.invalid"),
        403,
        "csrf_failed",
    )
    response = protected.post(
        ANALYSIS, "originAddress=" + "a" * 16384, content_type=FORM_TYPE, HTTP_X_CSRFTOKEN=token
    )
    error(response, 413, "request_too_large")
    error(
        protected.post(ANALYSIS, "{}", content_type="application/json", HTTP_X_CSRFTOKEN=token),
        415,
        "unsupported_content_type",
    )
    geocode_pair(offline)
    provider(offline, "routing", {"routes": []})
    error(post(protected, attributes, HTTP_X_CSRFTOKEN=token), 422, "no_routes")


@pytest.mark.parametrize(
    ("updates", "field"),
    [
        ({"spacingMiles": "26"}, "spacingMiles"),
        ({"spacingMiles": "10.0"}, "spacingMiles"),
        ({"loadLb": "-1"}, "loadLb"),
        ({"loadLb": "NaN"}, "loadLb"),
        ({"loadLb": "1e4"}, "loadLb"),
        ({"loadLb": "1000000"}, "loadLb"),
        ({"departureAt": "2026-12-12T10:30:00"}, "departureAt"),
        ({"departureAt": "2026-02-30T10:30:00+00:00"}, "departureAt"),
        ({"departureAt": "2026-02-28T10:30:00+00:64"}, "departureAt"),
        ({"departureAt": "2026-02-28T10:30:00-00:00"}, "departureAt"),
        ({"departureAt": "0001-01-01T00:00:00+01:00"}, "departureAt"),
        ({"originAddress": ""}, "origin"),
        ({"originAddress": "a" * 129}, "origin"),
        ({"destinationId": "https://attacker.invalid/?id=1"}, "destination"),
        ({"originAddress": "Example City", "originId": "duplicate"}, "origin"),
        ({"destinationAddress": ["First", "Second"]}, "form"),
        ({"destinationLat": "40"}, "form"),
    ],
)
def test_form_validation_rejects_before_network(client, offline, attributes, updates, field):
    body = error(post(client, {**attributes, **updates}), 400, "invalid_input")
    assert field in body["fields"]
    assert not offline.calls


def test_object_payload_and_form_field_count_are_bounded(client, offline):
    error(
        client.post(
            ANALYSIS, "{}", content_type="application/x-www-form-urlencoded; charset=latin-1"
        ),
        415,
        "unsupported_content_type",
    )
    error(post(client, {str(index): "v" for index in range(17)}), 413, "request_too_large")
    error(post(client, {}), 400, "invalid_input")
    assert not offline.calls


@pytest.mark.parametrize("days", [-2, 8])
def test_departure_window(client, offline, attributes, days):
    attributes["departureAt"] = views.iso_utc(datetime.now(UTC) + timedelta(days=days))
    error(post(client, attributes), 422, "departure_out_of_range")
    assert not offline.calls


@pytest.mark.parametrize("point", [(181, 0), (0, -91), (0, True), (0, None), (0, "40")])
def test_invalid_provider_coordinates_fail_safely(client, offline, attributes, point):
    provider(offline, "geocode", {"items": [location("bad", point)]})
    error(post(client, attributes), 502, "invalid_provider_response")


def test_no_match_wrong_country_and_missing_lookup(client, offline, attributes):
    def resolve(request):
        value = request.url.params["q"]
        return reply(
            {
                "items": []
                if value == "No match"
                else [location("foreign", (-100, 46), country="CAN")]
            }
        )

    offline.get(views.HERE_ENDPOINTS["geocode"]).mock(side_effect=resolve)
    provider(offline, "lookup", {}, status=404)
    error(post(client, {**attributes, "originAddress": "No match"}), 422, "location_not_found")
    error(post(client, attributes), 422, "unsupported_location")
    attributes.pop("originAddress")
    error(post(client, {**attributes, "originId": "here:missing"}), 422, "location_not_found")


def test_ambiguous_addresses_return_choices_without_routing(client, offline, attributes):
    provider(
        offline,
        "geocode",
        {
            "items": [
                location("first", BEND[0], label="First plausible match", score=0.98),
                location("second", BEND[1], label="Second plausible match", score=0.97),
            ]
        },
    )
    body = error(post(client, attributes), 422, "ambiguous_location")
    assert body["suggestions"] == [
        {"id": "first", "label": "First plausible match"},
        {"id": "second", "label": "Second plausible match"},
    ]


def test_distinct_high_confidence_and_identical_location_resolution(client, offline, attributes):
    def geocode(request):
        if request.url.params["q"] == "12345":
            return reply({"items": [location("end", BEND[-1])]})
        return reply(
            {
                "items": [
                    location("best", BEND[0]),
                    location("same-coordinate", BEND[0]),
                    location("worse", BEND[1], score=0.6),
                ]
            }
        )

    offline.get(views.HERE_ENDPOINTS["geocode"]).mock(side_effect=geocode)
    provider(offline, "routing", {"routes": options(attributes, 1)})
    assert post(client, attributes).status_code == 200


@pytest.mark.parametrize(
    ("point", "code", "status"),
    [
        (BEND[0], "invalid_input", 400),
        ((-120, 40), "route_too_long", 422),
    ],
)
def test_straight_line_guard_before_route_call(client, offline, attributes, point, code, status):
    geocode_pair(offline, destination=point)
    error(post(client, attributes), status, code)


def test_critical_notices_are_retained_and_unknown_codes_are_sanitized(client, offline, attributes):
    geocode_pair(offline)
    routes = options(attributes, 1)
    routes[0]["sections"][0]["notices"] = [
        {"code": "violatedVehicleRestriction", "severity": "critical", "detail": FAKE_AUTH},
        {"code": FAKE_AUTH, "severity": "critical"},
    ]
    provider(
        offline,
        "routing",
        {
            "routes": routes,
            "notices": [
                {"code": "violatedBlockedRoad", "severity": "critical"},
            ],
        },
    )
    response = post(client, attributes)
    route = response.json()["routes"][0]
    assert route["eligibility"]["eligible"] is False
    assert route["notices"] == [
        {"severity": "critical", "code": "violatedBlockedRoad"},
        {"severity": "critical", "code": "violatedVehicleRestriction"},
        {"severity": "critical", "code": "unrecognized_notice"},
    ]
    assert FAKE_AUTH not in response.content.decode()


def test_duplicate_geometry_and_malformed_alternatives_are_omitted(client, offline, attributes):
    geocode_pair(offline)
    routes = options(attributes, 1)
    routes.extend(
        [{"id": "duplicate", "sections": routes[0]["sections"]}, {"id": "broken", "sections": []}]
    )
    provider(offline, "routing", {"routes": routes})
    data = post(client, attributes).json()
    assert len(data["routes"]) == 1
    assert [warning["code"] for warning in data["warnings"]] == [
        "fewer_routes_available",
        "invalid_routes_omitted",
        "duplicate_routes_omitted",
        "weather_not_configured",
    ]


@pytest.mark.parametrize(
    ("upstream", "status", "code"),
    [
        (400, 502, "invalid_provider_response"),
        (401, 503, "provider_unavailable"),
        (403, 503, "provider_unavailable"),
        (429, 503, "provider_rate_limited"),
        (500, 503, "provider_unavailable"),
        (302, 502, "invalid_provider_response"),
    ],
)
def test_provider_failures_are_sanitized_and_redirects_are_never_followed(
    client,
    offline,
    caplog,
    upstream,
    status,
    code,
):
    caplog.set_level(logging.INFO)
    request = provider(
        offline,
        "autocomplete",
        {"title": FAKE_AUTH},
        status=upstream,
        headers={"Location": "https://untrusted.invalid/redirect", "Retry-After": "8600"},
    )
    response = client.get(SUGGESTIONS, {"q": "Example City"})
    error(response, status, code)
    assert request.call_count == 1
    assert FAKE_AUTH not in caplog.text
    if upstream == 429:
        assert response["Retry-After"] == "300"


def test_query_that_looks_like_url_only_becomes_a_here_query(client, offline):
    upstream = provider(offline, "autocomplete", {"items": []})
    hostile = "https://untrusted.invalid/path?a=xyz"
    assert client.get(SUGGESTIONS, {"q": hostile}).status_code == 200
    assert upstream.calls.last.request.url.host == "autocomplete.search.hereapi.com"
    assert upstream.calls.last.request.url.params["q"] == hostile


@pytest.mark.parametrize("failure", [httpx.ReadTimeout, httpx.ConnectError, httpx.ConnectTimeout])
def test_timeouts_and_connection_errors_bound_retry(client, offline, failure):
    upstream = offline.get(views.HERE_ENDPOINTS["autocomplete"]).mock(side_effect=failure)
    response = client.get(SUGGESTIONS, {"q": "Example City"})
    if failure is httpx.ConnectError:
        error(response, 503, "provider_unavailable")
    else:
        error(response, 504, "provider_timeout")
    assert upstream.call_count == (2 if failure is httpx.ConnectTimeout else 1)


def test_next_call_respects_elapsed_total_deadline(offline):
    with views.HereClient() as here:
        here.deadline = time.monotonic() - 1
        with pytest.raises(views.ApiProblem, match="provider_timeout"):
            here.get("autocomplete", {})
    assert not offline.calls


@pytest.mark.parametrize(
    ("payload", "headers"),
    [
        (b"{broken", {}),
        (b"[1,2]", {}),
        ({"items": "broken"}, {}),
        ({"items": [{"id": "here:test:1"}]}, {}),
        ({"items": [{"id": "https://evil.invalid/?id=x", "title": "Label"}]}, {}),
        ({"items": []}, {"Content-Type": "text/html"}),
        (gzip.compress(b'{"items":[]}'), {"Content-Encoding": "gzip"}),
        (b"0" * 262145, {}),
    ],
)
def test_malformed_and_oversized_provider_payloads(client, offline, payload, headers):
    provider(offline, "autocomplete", payload, headers=headers)
    error(client.get(SUGGESTIONS, {"q": "Example City"}), 502, "invalid_provider_response")


def test_local_throttle_and_provider_budget(client, offline, settings, monkeypatch):
    monkeypatch.setattr(views.time, "time", lambda: 1800)
    cache = caches["here_limits"]
    cache.set("suggestions:" + views.hashlib.sha256(b"127.0.0.1").hexdigest()[:24] + ":60:30", 60)
    response = client.get(SUGGESTIONS, {"q": "Example"})
    error(response, 429, "rate_limited")
    assert response["Retry-After"] == "60"
    cache.clear()
    settings.HERE_QUOTAS = {60: "1"}
    provider(offline, "autocomplete", {"items": []})
    assert client.get(SUGGESTIONS, {"q": "Example"}).status_code == 200
    error(client.get(SUGGESTIONS, {"q": "Example"}), 503, "provider_budget_exhausted")


def test_unavailable_limiter_does_not_make_upstream_requests(client, offline, monkeypatch):
    def unavailable(*args, **kwargs):
        raise OSError("quota service unavailable")

    monkeypatch.setattr(caches["here_limits"], "set", unavailable)
    error(client.get(SUGGESTIONS, {"q": "Example City"}), 503, "rate_limit_unavailable")
    assert not offline.calls


def test_unreachable_tls_redis_fails_closed(client, offline, settings):
    unavailable_caches = {
        **settings.CACHES,
        "here_limits": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": "rediss://127.0.0.1:1",
            "OPTIONS": {"socket_connect_timeout": 0.1},
        },
    }
    with override_settings(CACHES=unavailable_caches):
        error(client.get(SUGGESTIONS, {"q": "Example City"}), 503, "rate_limit_unavailable")
    assert not offline.calls


@pytest.mark.parametrize("config", ["disabled", "unlicensed_budget", "no_production_cache"])
def test_provider_access_gate(client, offline, settings, config):
    if config == "disabled":
        settings.HERE_LIVE_ENABLED = False
    elif config == "unlicensed_budget":
        settings.HERE_QUOTAS = {1: "0"}
    else:
        settings.DEBUG = False
        settings.HERE_RATE_LIMIT_REDIS_URL = ""
    error(
        client.get(SUGGESTIONS, {"q": "Example City"}, secure=True), 503, "provider_not_configured"
    )
    assert not offline.calls


def test_duplicate_route_preserves_critical_restriction_on_first_geometry(
    client,
    offline,
    attributes,
):
    geocode_pair(offline)
    one = options(attributes, 1)[0]
    duplicate = {
        "id": "alternate-id",
        "sections": one["sections"],
        "notices": [{"code": "violatedBlockedRoad", "severity": "critical"}],
    }
    provider(offline, "routing", {"routes": [one, duplicate]})
    data = post(client, attributes).json()
    assert len(data["routes"]) == 1
    route = data["routes"][0]
    assert route["eligibility"]["eligible"] is False
    assert route["notices"] == [{"code": "violatedBlockedRoad", "severity": "critical"}]


def test_weak_single_geocode_match_does_not_guess_destination(client, offline, attributes):
    provider(offline, "geocode", {"items": [location("unrelated", BEND[0], score=0.3)]})
    body = error(post(client, attributes), 422, "location_not_found")
    assert "origin" in body["fields"]


def test_oversized_normalized_route_is_not_returned(client, offline, attributes, monkeypatch):
    monkeypatch.setattr(views, "MAX_ANALYSIS_BYTES", 100)
    geocode_pair(offline)
    provider(offline, "routing", {"routes": options(attributes, 1)})
    error(post(client, attributes), 502, "route_payload_too_large")


def test_location_details_supply_origin_coordinates_and_csrf_cookie(client, offline):
    here = provider(offline, "lookup", location("here:test:origin", BEND[0]))
    response = client.get("/api/geocoding/location/", {"id": "here:test:origin"})
    assert response.status_code == 200
    assert response.json() == {
        "id": "here:test:origin",
        "label": "Example City",
        "coordinates": list(BEND[0]),
    }
    assert "csrftoken" in response.cookies
    assert response["Cache-Control"] == "no-store"
    assert here.call_count == 1


def test_location_details_reject_ambiguous_query_shape(client, offline):
    response = client.get(
        "/api/geocoding/location/", {"id": "here:test:origin", "q": "Other address"}
    )
    error(response, 400, "invalid_input")
    assert not offline.calls


def test_location_details_geocode_typed_origin(client, offline):
    provider(offline, "geocode", {"items": [location("here:test:origin", BEND[0])]})
    response = client.get("/api/geocoding/location/", {"q": "Example City"})
    assert response.status_code == 200
    assert response.json()["coordinates"] == list(BEND[0])


@pytest.mark.parametrize("fetch_site", ["cross-site", "same-site"])
def test_third_party_browser_requests_do_not_consume_provider_quota(client, offline, fetch_site):
    for path in (SUGGESTIONS + "?q=Example", "/api/geocoding/location/?id=example"):
        response = client.get(path, HTTP_SEC_FETCH_SITE=fetch_site)
        error(response, 403, "cross_origin_request")
        assert "Access-Control-Allow-Origin" not in response.headers
    assert not offline.calls


def test_same_origin_browser_requests_retain_autocomplete(client, offline):
    upstream = provider(offline, "autocomplete", {"items": []})
    assert (
        client.get(SUGGESTIONS + "?q=Example", HTTP_SEC_FETCH_SITE="same-origin").status_code == 200
    )
    assert upstream.call_count == 1


def test_here_429_uses_shared_cooldown_across_operations(client, offline):
    upstream = provider(offline, "autocomplete", {}, status=429, headers={"Retry-After": "15"})
    error(client.get(SUGGESTIONS + "?q=Example"), 503, "provider_rate_limited")
    response = client.get("/api/geocoding/location/?id=example")
    error(response, 503, "provider_rate_limited")
    assert response.headers["Retry-After"] == "15"
    assert upstream.call_count == 1
    assert len(offline.calls) == 1


def test_routing_alternatives_reserve_the_configured_weight_before_provider_call(
    client, offline, settings, attributes
):
    settings.HERE_QUOTAS = {"month": "4"}
    settings.HERE_ROUTE_REQUEST_UNITS = "3"
    geocoding = geocode_pair(offline)
    error(post(client, attributes), 503, "provider_budget_exhausted")
    assert geocoding.call_count == 2
    assert len(offline.calls) == 2


def test_budget_denial_preserves_all_windows_and_reports_longest_wait(monkeypatch):
    monkeypatch.setattr(views.time, "time", lambda: 1800)
    cache = caches["here_limits"]
    cache.set_many({"quota:60:30": 8, "quota:86400:0": 60})
    for _ in range(3):
        with pytest.raises(views.ApiProblem, match="provider_budget_exhausted") as rejected:
            views.reserve_quota("quota", {1: 10, 60: 8, 86400: 60}, status=503)
        assert rejected.value.retry_after == 84600
    assert cache.get("quota:1:1800") is None
    assert cache.get("quota:60:30") == 8
    assert cache.get("quota:86400:0") == 60


def test_autocomplete_leaves_provider_budget_for_typed_location(client, offline, settings):
    settings.HERE_QUOTAS = {"month": "4"}
    suggestions = provider(offline, "autocomplete", {"items": []})
    geocode = geocode_pair(offline)
    for _ in range(3):
        assert client.get(SUGGESTIONS, {"q": "Example"}).status_code == 200
    error(client.get(SUGGESTIONS, {"q": "Example"}), 503, "provider_budget_exhausted")
    assert client.get("/api/geocoding/location/", {"q": "Example City"}).status_code == 200
    error(
        client.get("/api/geocoding/location/", {"q": "Example City"}),
        503,
        "provider_budget_exhausted",
    )
    assert suggestions.call_count == 3
    assert geocode.call_count == 1


@pytest.mark.parametrize(
    ("when", "key"),
    [
        (datetime(2028, 2, 29, 23, 59, 59, tzinfo=UTC), "2028-02"),
        (datetime(2030, 12, 31, 23, 59, 59, tzinfo=UTC), "2030-12"),
    ],
)
def test_monthly_quota_resets_at_the_utc_calendar_boundary(when, key):
    assert views.quota_window("month", when.timestamp()) == (key, 1)
    next_key, _ = views.quota_window("month", when.timestamp() + 1)
    assert next_key != key


@pytest.mark.skipif(
    os.environ.get("ROUTECAST_TEST_REDIS") != "1", reason="requires loopback TLS Redis"
)
def test_tls_redis_limits_weighted_concurrent_requests_across_connections(settings):
    location = urlsplit(settings.CACHES["here_limits"]["LOCATION"])
    assert location.scheme == "rediss" and location.hostname in {"localhost", "127.0.0.1"}
    bucket = f"redis-audit:{uuid4().hex}"

    def attempt(_):
        try:
            views.reserve_quota(bucket, {86400: 100, "month": 12}, status=503, units=3)
        except views.ApiProblem as problem:
            assert problem.code == "provider_budget_exhausted"
            return False
        return True

    with ThreadPoolExecutor(max_workers=12) as pool:
        assert sum(pool.map(attempt, range(24))) == 4
    cache = caches["here_limits"]
    for period in (86400, "month"):
        window, _ = views.quota_window(period, time.time())
        key = f"{bucket}:{period}:{window}"
        assert cache.get(key) == 12
        assert 0 < cache._cache.get_client().ttl(cache.make_key(key))
