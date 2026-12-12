import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from fractions import Fraction

import httpx
import pytest
import respx
from django.core.cache import caches
from test_routing import BEND, section
from test_routing_api import FAKE_AUTH, geocode_pair, post, provider, reply

from spotter import views

NOW = datetime.now(UTC).replace(second=0, microsecond=0)
WINDOW = views.utc_hours(NOW, NOW + timedelta(hours=2))
POINTS = [(-83.9, 40.0), (-83.88, 40.01), (-83.86, 40.02), (-83.84, 40.03)]
URL = f"{views.WEATHER_BASE_URL}/forecast"


@pytest.fixture(autouse=True)
def mocked_services(settings):
    settings.DEBUG = True
    settings.HERE_LIVE_ENABLED = True
    settings.HERE_API_KEY = FAKE_AUTH
    settings.HERE_QUOTAS = {1: "100", 60: "100", 86400: "100"}
    settings.OPEN_METEO_LIVE_ENABLED = True
    settings.OPEN_METEO_BASE_URL = views.WEATHER_BASE_URL
    settings.OPEN_METEO_BATCH_SIZE = "20"
    settings.OPEN_METEO_CONCURRENCY = "2"
    settings.OPEN_METEO_SITE_QUOTAS = {60: "300", 3600: "1200", 86400: "4000"}
    for alias in ("here_limits", "weather_forecasts"):
        caches[alias].clear()
    with respx.mock(assert_all_mocked=True) as router:
        yield router
    for alias in ("here_limits", "weather_forecasts"):
        caches[alias].clear()


def requested_window(request):
    query = request.url.params
    start = datetime.fromisoformat(query["start_hour"]).replace(tzinfo=UTC)
    end = datetime.fromisoformat(query["end_hour"]).replace(tzinfo=UTC)
    return views.utc_hours(start, end)


def requested_points(request):
    params = request.url.params
    return list(
        zip(
            map(float, params["longitude"].split(",")),
            map(float, params["latitude"].split(",")),
            strict=True,
        )
    )


def hourly(point, window, *, wind=16.09344, rain=0, showers=0, snow=0):
    hours = list(range(window.start, window.end + 1, views.HOUR_S))
    fields = dict(zip(views.WEATHER_UNITS, (wind, rain, showers, snow), strict=True))
    return {
        "longitude": point[0],
        "latitude": point[1],
        "timezone": "GMT",
        "utc_offset_seconds": 0,
        "hourly_units": {"time": "unixtime", **views.WEATHER_UNITS},
        "hourly": {
            "time": hours,
            **{
                name: [value(hour) if callable(value) else value for hour in hours]
                for name, value in fields.items()
            },
        },
    }


def forecast_response(request, **conditions):
    points = requested_points(request)
    rows = [hourly(point, requested_window(request), **conditions) for point in points]
    return reply(rows[0] if len(rows) == 1 else rows)


def fetch(points=POINTS[:1], window=WINDOW, *, timeout=3):
    return views.load_forecasts(points, window, time.monotonic() + timeout, reference=NOW)


@pytest.mark.parametrize("size", [1, 3])
def test_successful_locations_validate_parameters_units_and_retrieval_time(mocked_services, size):
    upstream = mocked_services.get(URL).mock(
        side_effect=lambda req: forecast_response(
            req,
            rain=2.54,
            showers=3.81,
            snow=2.54,
        )
    )
    series = fetch(POINTS[:size]).series
    assert list(series) == POINTS[:size]
    request = upstream.calls.last.request
    assert request.url.params["hourly"] == "wind_speed_10m,rain,showers,snowfall"
    assert request.url.params["timeformat"] == "unixtime"
    assert request.url.params["timezone"] == "GMT"
    assert request.url.host == "api.open-meteo.com"
    for forecast in series.values():
        matching = views.weather_at(forecast, NOW)
        assert matching.wind_mph == 10
        assert matching.rain_in_hr == Fraction("0.25")
        assert matching.snow_in_hr == 1
        assert forecast.expires_at - forecast.retrieved_at == timedelta(hours=1)
        assert forecast.is_fresh(datetime.now(UTC))
    assert upstream.call_count == 1


def test_batching_is_concurrent_bounded_and_deduplicates_coordinates(mocked_services, settings):
    settings.OPEN_METEO_BATCH_SIZE = "2"
    settings.OPEN_METEO_CONCURRENCY = "2"
    barrier = threading.Barrier(2, timeout=2)
    sizes = []

    def response(request):
        sizes.append(len(requested_points(request)))
        barrier.wait()
        return forecast_response(request)

    upstream = mocked_services.get(URL).mock(side_effect=response)
    repeated = [(-83.9000002, 40.0000001), POINTS[2]]
    data = fetch([*POINTS, *repeated])
    assert set(data.series) == set(POINTS)
    assert not data.failures
    assert upstream.call_count == 2
    assert sizes == [2, 2]


def test_forecast_cache_reuses_series_only_for_matching_coordinates_and_covered_hours(
    mocked_services,
):
    upstream = mocked_services.get(URL).mock(side_effect=forecast_response)
    assert fetch().series
    narrower = views.HourWindow(WINDOW.start + views.HOUR_S, WINDOW.end)
    assert fetch(window=narrower).series
    assert upstream.call_count == 1
    assert fetch(POINTS[1:2], window=narrower).series
    assert upstream.call_count == 2
    wider = views.HourWindow(WINDOW.start, WINDOW.end + views.HOUR_S)
    assert fetch(window=wider).series[POINTS[0]].requested == wider
    assert upstream.call_count == 3


def test_stale_cache_is_refetched_and_never_used_during_provider_failure(mocked_services):
    point = POINTS[0]
    stale = views.ForecastSeries(
        point,
        WINDOW,
        NOW - timedelta(hours=1),
        {WINDOW.start: views.WeatherValues(Fraction(12), None, None)},
    )
    caches["weather_forecasts"].set(views.weather_key(point), stale)
    upstream = mocked_services.get(URL).mock(side_effect=forecast_response)
    assert fetch().series[point].retrieved_at > stale.retrieved_at
    assert upstream.call_count == 1
    timing = views.CheckpointTiming(point, NOW, WINDOW)
    batch = views.ForecastBatch({point: stale}, {})
    assert views.evaluate_checkpoint(timing, batch, Decimal(0), NOW).issue == "weather_stale"
    other = POINTS[1]
    caches["weather_forecasts"].set(views.weather_key(other), replace(stale, point=other))
    upstream.mock(return_value=reply({}, status=500))
    unavailable = fetch([other])
    assert unavailable.series == {} and unavailable.failures[other] == "weather_unavailable"


def test_inflight_cache_claim_avoids_duplicate_simultaneous_requests(mocked_services):
    started, complete = threading.Event(), threading.Event()

    def response(request):
        started.set()
        assert complete.wait(2)
        return forecast_response(request)

    upstream = mocked_services.get(URL).mock(side_effect=response)
    with ThreadPoolExecutor(max_workers=1) as pool:
        priming = pool.submit(fetch)
        try:
            assert started.wait(2)
            assert fetch().failures == {POINTS[0]: "weather_pending"}
        finally:
            complete.set()
        assert priming.result(timeout=2).series
    assert fetch().series
    assert upstream.call_count == 1


def test_49_hour_positions_can_use_the_same_normalized_forecast_series(mocked_services):
    upstream = mocked_services.get(URL).mock(side_effect=forecast_response)
    anchor = NOW.replace(minute=15)
    window = views.utc_hours(anchor, anchor + timedelta(hours=48))
    series = fetch(window=window).series[POINTS[0]]
    values = [views.weather_at(series, anchor + timedelta(hours=offset)) for offset in range(49)]
    assert all(value.complete and value.wind_mph == 10 for value in values)
    assert len(series.hours) == 50
    assert upstream.call_count == 1


@pytest.mark.parametrize(
    ("eta_label", "expected_rain", "expected_wind"),
    [
        ("2026-11-01T01:00:00-04:00", 0, 0),
        ("2026-11-01T01:30:00-04:00", 1, 30),
        ("2026-11-01T01:00:00-05:00", 1, 60),
        ("2026-11-01T01:30:00-05:00", 3, 40),
        ("2026-11-01T02:00:00-05:00", 3, 20),
    ],
)
def test_dst_offsets_and_utc_accumulation_at_and_between_hours(
    eta_label, expected_rain, expected_wind
):
    base = datetime(2026, 11, 1, 5, tzinfo=UTC)
    hours = views.utc_hours(base, base + timedelta(hours=2))
    values = [
        views.WeatherValues(Fraction(w), Fraction(rain), Fraction(rain))
        for w, rain in [(0, 0), (60, 1), (20, 3)]
    ]
    series = views.ForecastSeries(
        POINTS[0],
        hours,
        base,
        dict(zip(range(hours.start, hours.end + 1, 3600), values, strict=True)),
    )
    eta = datetime.fromisoformat(eta_label)
    matched = views.weather_at(series, eta)
    assert matched.rain_in_hr == matched.snow_in_hr == expected_rain
    assert matched.wind_mph == expected_wind


def test_missing_hours_and_invalid_values_do_not_get_filled_with_zeros(mocked_services):
    def response(request):
        payload = hourly(POINTS[0], WINDOW, wind=None, rain=-1, showers=0, snow=1.27)
        payload["hourly"]["wind_speed_10m"][0] = float("nan")
        payload["hourly"]["rain"][0] = float("inf")
        payload["hourly"]["showers"][0] = "not a measurement"
        for column in payload["hourly"].values():
            column.pop(1)
        return reply(payload)

    mocked_services.get(URL).mock(side_effect=response)
    series = fetch().series[POINTS[0]]
    assert WINDOW.start + views.HOUR_S not in series.hours
    assert series.hours[WINDOW.start] == views.WeatherValues(None, None, Fraction("0.5"))
    assert views.weather_at(series, datetime.fromtimestamp(WINDOW.start + 1800, UTC)) == (
        views.WeatherValues()
    )


@pytest.mark.parametrize(
    "value",
    [
        Decimal("1e-9999999"),
        Decimal("NaN"),
        Decimal("Infinity"),
        Decimal("1000001"),
        -1,
        True,
        "2.0",
    ],
)
def test_provider_numeric_validation_bounds_fraction_cost(value):
    assert views.provider_measure(value) is None


def test_forecast_matching_does_not_interpolate_liquid_or_confuse_snow_depth():
    data = views.convert_weather(
        Decimal("88.51392"), Decimal("12.7"), Decimal("12.7"), Decimal("7.62")
    )
    assert data == views.WeatherValues(Fraction(55), Fraction(1), Fraction(3))
    snow_only = views.convert_weather(0, 0, None, Decimal("2.54"))
    assert snow_only.rain_in_hr is None and snow_only.snow_in_hr == 1


@pytest.mark.parametrize(
    "bad_response",
    [
        "text",
        "bad_count",
        "wrong_units",
        "wrong_timezone",
        "boolean_offset",
        "out_of_order",
        "wrong_site",
        "misaligned_hour",
        "missing_hourly",
        "misaligned_column",
        "oversized",
        "redirect",
    ],
)
def test_invalid_provider_payloads_fail_safely(mocked_services, bad_response):
    sample = hourly(POINTS[0], WINDOW)
    status, headers = 200, {}
    if bad_response == "text":
        sample = b"not JSON"
    elif bad_response == "bad_count":
        sample = [sample, sample]
    elif bad_response == "wrong_units":
        sample["hourly_units"]["snowfall"] = "mm"
    elif bad_response == "wrong_timezone":
        sample["utc_offset_seconds"] = -18000
    elif bad_response == "boolean_offset":
        sample["utc_offset_seconds"] = False
    elif bad_response == "out_of_order":
        sample["hourly"]["time"].reverse()
    elif bad_response == "wrong_site":
        sample["latitude"] = 10
    elif bad_response == "misaligned_hour":
        sample["hourly"]["time"][0] += 1
    elif bad_response == "missing_hourly":
        sample.pop("hourly")
    elif bad_response == "misaligned_column":
        sample["hourly"]["wind_speed_10m"].pop()
    elif bad_response == "oversized":
        sample = b"1" * 524_289
    else:
        status, headers = 302, {"Location": "https://untrusted.invalid/"}
    upstream = mocked_services.get(URL).mock(
        side_effect=lambda request: reply(
            sample,
            status=status,
            headers=headers,
        )
    )
    assert fetch().failures == {POINTS[0]: "weather_invalid_response"}
    assert upstream.call_count == 1


def test_bad_location_does_not_discard_other_locations_in_the_batch(mocked_services):
    good = hourly(POINTS[0], WINDOW)
    bad = hourly(POINTS[1], WINDOW)
    bad["hourly_units"]["wind_speed_10m"] = "mph"
    mocked_services.get(URL).mock(return_value=reply([good, bad]))
    result = fetch(POINTS[:2])
    assert list(result.series) == POINTS[:1]
    assert result.failures == {POINTS[1]: "weather_invalid_response"}


@pytest.mark.parametrize("exception", [httpx.ConnectTimeout, httpx.ReadTimeout, httpx.ConnectError])
def test_provider_timeouts_are_bounded_and_only_connect_timeout_retries(mocked_services, exception):
    upstream = mocked_services.get(URL).mock(side_effect=exception)
    expected = "weather_unavailable" if exception is httpx.ConnectError else "weather_timeout"
    assert fetch().failures == {POINTS[0]: expected}
    assert upstream.call_count == (2 if exception is httpx.ConnectTimeout else 1)


def test_budget_counts_sites_per_http_batch_and_failures_do_not_bypass_it(
    mocked_services, settings
):
    settings.OPEN_METEO_SITE_QUOTAS = {60: "3"}
    upstream = mocked_services.get(URL).mock(side_effect=forecast_response)
    assert fetch(POINTS[:2]).series
    assert upstream.call_count == 1
    assert fetch(POINTS[2:]).failures == dict.fromkeys(POINTS[2:], "weather_quota_limited")
    assert upstream.call_count == 1


def test_provider_429_sets_cooldown_for_other_forecasts_without_leaking_payload(
    mocked_services,
    caplog,
):
    caplog.set_level(logging.INFO)
    upstream = mocked_services.get(URL).mock(
        return_value=reply(
            {"detail": FAKE_AUTH},
            status=429,
            headers={"Retry-After": "60"},
        )
    )
    assert fetch().failures[POINTS[0]] == "weather_rate_limited"
    assert fetch(POINTS[1:2]).failures[POINTS[1]] == "weather_rate_limited"
    assert upstream.call_count == 1
    assert FAKE_AUTH not in caplog.text


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("OPEN_METEO_BASE_URL", "https://untrusted.invalid/v1"),
        ("OPEN_METEO_BASE_URL", "https://api.open-meteo.com@untrusted.invalid/v1"),
        ("OPEN_METEO_BATCH_SIZE", "500"),
        ("OPEN_METEO_CONCURRENCY", "0"),
        ("OPEN_METEO_LIVE_ENABLED", False),
        ("DEBUG", False),
    ],
)
def test_configuration_gate_blocks_untrusted_destination_and_limits(
    mocked_services,
    settings,
    name,
    value,
):
    setattr(settings, name, value)
    assert fetch().failures == {POINTS[0]: "weather_not_configured"}
    assert not mocked_services.calls


def test_expired_deadline_and_invalid_inputs_do_not_make_provider_calls(
    mocked_services, monkeypatch
):
    assert fetch(timeout=-1).failures[POINTS[0]] == "weather_timeout"
    with pytest.raises(views.ProviderDataError):
        fetch([(181.0, 0.0)])
    with pytest.raises(views.ProviderDataError):
        fetch(window=views.HourWindow(WINDOW.start - 2, WINDOW.end))
    monkeypatch.setattr(views, "MAX_WEATHER_POINTS", 1)
    with pytest.raises(views.ProviderDataError):
        fetch(POINTS[:2])
    with pytest.raises(views.ProviderDataError):
        fetch([*POINTS, *POINTS])
    assert not mocked_services.calls


def trip_fields(departure, spacing=10):
    return {
        "originAddress": "Example City",
        "destinationAddress": "12345",
        "departureAt": views.iso_utc(departure),
        "loadLb": "30000",
        "spacingMiles": str(spacing),
    }


@pytest.mark.parametrize("spacing", [10, 25, 50])
def test_complete_pipeline_deduplicates_points_but_matches_distinct_route_etas(
    client,
    mocked_services,
    spacing,
):
    departure = (NOW + timedelta(hours=1)).replace(minute=5, second=0, microsecond=0)
    geocode_pair(mocked_services)
    fast = section(BEND, departure, seconds=[600, 600, 600])
    slow_shape = [BEND[0], (-83.89, 40.21), BEND[2], BEND[-1]]
    slow = section(slow_shape, departure, seconds=[2400, 2400, 2400])
    provider(
        mocked_services,
        "routing",
        {
            "routes": [
                {"id": "slow", "sections": [slow]},
                {"id": "fast", "sections": [fast]},
            ]
        },
    )
    threshold = views.utc_hours(departure, departure).start + views.HOUR_S
    meteo = mocked_services.get(URL).mock(
        side_effect=lambda req: forecast_response(
            req,
            wind=lambda hour: 100 if hour > threshold else 10,
        )
    )
    response = post(client, trip_fields(departure, spacing))
    assert response.status_code == 200, response.content
    data = response.json()
    slow, fast = data["routes"]
    same_place_slow, same_place_fast = slow["checkpoints"][-1], fast["checkpoints"][-1]
    assert same_place_slow["coordinates"] == same_place_fast["coordinates"]
    assert same_place_slow["weather"]["windMph"] > same_place_fast["weather"]["windMph"]
    assert same_place_slow["risk"] == "no_travel"
    assert same_place_fast["risk"] == "low"
    assert slow["eligibility"]["reasons"] == ["no_travel"]
    assert fast["riskSummary"]["weatherCoveragePercent"] == 100
    assert fast["riskSummary"]["lowM"] == fast["distanceM"]
    assert data["recommendation"]["routeId"] == fast["id"]
    assert data["corridor"] is None and data["expiresAt"]
    queries = [point for call in meteo.calls for point in requested_points(call.request)]
    assert len(queries) == len(set(queries))
    assert queries.count(tuple(same_place_fast["coordinates"])) == 1
    assert all(point["geometryRef"]["line"] == 0 for point in fast["checkpoints"])
    assert sum(segment["distanceM"] for segment in slow["riskSegments"]) == pytest.approx(
        slow["distanceM"],
    )
    assert FAKE_AUTH not in response.content.decode()


def test_uncertain_span_fallback_and_horizon_limits_preserve_routes(client, mocked_services):
    departure = (NOW + timedelta(hours=1)).replace(minute=40, second=0, microsecond=0)
    geocode_pair(mocked_services)
    uncertain = section(BEND, departure, seconds=[2400, 2400, 2400])
    uncertain.pop("spans")
    provider(mocked_services, "routing", {"routes": [{"id": "degraded", "sections": [uncertain]}]})
    upstream = mocked_services.get(URL).mock(side_effect=forecast_response)
    data = post(client, trip_fields(departure)).json()
    route = data["routes"][0]
    assert route["etaQuality"] == "section"
    assert route["checkpoints"][1]["etaWindow"]["earliestAt"] == route["departureAt"]
    assert route["checkpoints"][1]["weather"]["status"] == "weather_eta_unreliable"
    assert set(route["eligibility"]["reasons"]) == {
        "insufficient_weather_coverage",
        "unreliable_eta",
    }
    assert len(requested_points(upstream.calls.last.request)) == 2
    assert data["recommendation"]["routeId"] is None


def test_late_checkpoints_outside_the_weather_horizon_have_unknown_coverage(
    client,
    mocked_services,
):
    horizon = views.weather_horizon(NOW)
    departure = datetime.fromtimestamp(horizon.end - 1800, UTC)
    geocode_pair(mocked_services)
    late = section(BEND, departure, seconds=[1800, 1800, 1800])
    provider(mocked_services, "routing", {"routes": [{"id": "late", "sections": [late]}]})
    mocked_services.get(URL).mock(side_effect=forecast_response)
    data = post(client, trip_fields(departure)).json()
    route = data["routes"][0]
    assert route["checkpoints"][0]["risk"] == "low"
    assert route["checkpoints"][-1]["weather"]["status"] == "weather_outside_window"
    assert route["riskSummary"]["averageRisk"] is None
    assert route["riskSummary"]["unknownM"] > 0
    assert data["recommendation"]["routeId"] is None


def test_entire_trip_beyond_forecast_horizon_skips_weather_calls(client, mocked_services):
    horizon = views.weather_horizon(NOW)
    departure = datetime.fromtimestamp(horizon.end + 3600, UTC)
    geocode_pair(mocked_services)
    route_section = section(BEND, departure)
    provider(
        mocked_services, "routing", {"routes": [{"id": "beyond", "sections": [route_section]}]}
    )
    response = post(client, trip_fields(departure))
    assert response.status_code == 200
    data = response.json()
    route = data["routes"][0]
    assert route["riskSummary"]["unknownM"] == route["distanceM"]
    assert data["expiresAt"] is None
    assert data["recommendation"]["routeId"] is None
    assert all(call.request.url.host != "api.open-meteo.com" for call in mocked_services.calls)


def test_checkpoint_budgets_and_bad_internal_timing_are_rejected_before_fetch(mocked_services):
    route = {"checkpoints": [{}] * (views.MAX_CHECKPOINTS + 1)}
    with pytest.raises(views.ProviderDataError):
        views.analyze_route_weather({"routes": [route]}, Decimal(0), time.monotonic() + 3)
    point = {"coordinates": POINTS[0], "eta": "2026-12-01", "etaQuality": "section"}
    with pytest.raises(views.ProviderDataError):
        views.checkpoint_timing(point, views.weather_horizon(NOW))
    point["eta"] = views.iso_utc(NOW)
    timing = views.checkpoint_timing(point, views.weather_horizon(NOW))
    assert timing.issue == "weather_eta_unreliable"
    assert not mocked_services.calls


def test_short_section_estimate_retains_uncertainty_for_forecast_matching():
    start = NOW.replace(minute=5)
    end = start + timedelta(minutes=30)
    point = {
        "coordinates": POINTS[0],
        "eta": views.iso_utc(start + timedelta(minutes=10)),
        "etaQuality": "section",
        "etaWindow": {"earliestAt": views.iso_utc(start), "latestAt": views.iso_utc(end)},
    }
    timing = views.checkpoint_timing(point, views.weather_horizon(NOW))
    assert timing.uncertainty == (start, end)
    assert timing.hours == views.utc_hours(start, end)


def test_exact_section_boundary_preserves_provider_eta_and_geometry_vertex():
    departure = NOW + timedelta(hours=1)
    start = (-100.0, 39.0)
    end = views.GEOD.fwd(*start, 90, 250 * views.METRES_PER_MILE)[:2]
    interior = views.GEOD.fwd(*end, 85, 35 * views.METRES_PER_MILE)[:2]
    first = section([start, end], departure, seconds=[12000], after=300)
    first.pop("spans")
    assert first["summary"]["length"] == 402336
    second = section([end, end, interior], departure + timedelta(seconds=12300), seconds=[0, 1600])
    route = views.normalize_route({"sections": [first, second]}, departure, [])
    checkpoints = views.route_checkpoints(route, 50)
    boundary = checkpoints[5]
    assert boundary["distanceM"] == 402336
    assert boundary["eta"] == views.iso_utc(departure + timedelta(seconds=12000))
    assert boundary["etaQuality"] == "scheduled" and boundary["etaWindow"] is None
    assert boundary["geometryRef"] == {"line": 0, "vertex": 1}
    assert checkpoints[-1]["geometryRef"] == {"line": 0, "vertex": 2}


def test_open_meteo_request_does_not_start_after_a_deadline(mocked_services):
    with views.OpenMeteo(time.monotonic() - 1) as provider:
        with pytest.raises(httpx.ReadTimeout):
            provider.request(POINTS[:1], WINDOW)
    assert not mocked_services.calls


def test_opt_in_corridor_reuses_normalized_forecasts_without_changing_recommendation(
    client,
    mocked_services,
):
    departure = (NOW + timedelta(hours=1)).replace(minute=5, second=0, microsecond=0)
    geocode_pair(mocked_services)
    routes = [{"id": "origin-to-destination", "sections": [section(BEND, departure)]}]
    provider(mocked_services, "routing", {"routes": routes})
    upstream = mocked_services.get(URL).mock(
        side_effect=lambda request: forecast_response(
            request,
            wind=lambda hour: 16 if hour % 7200 else 33,
            rain=5.08,
            snow=2.54,
        )
    )
    base = post(client, trip_fields(departure))
    assert base.status_code == 200, base.content
    assert base.json()["corridor"] is None
    route_points = upstream.call_count

    response = post(client, {**trip_fields(departure), "includeCorridor": "1"})
    assert response.status_code == 200, response.content
    result = response.json()
    corridor = result["corridor"]
    assert result["recommendation"] == base.json()["recommendation"]
    assert result["routes"][0]["riskSummary"] == base.json()["routes"][0]["riskSummary"]
    assert corridor["expiresAt"]
    assert len(corridor["frames"]) == 49
    assert len(corridor["frames"][0]["wind"]) == corridor["siteCount"]
    assert corridor["frames"][0]["wind"] != corridor["frames"][1]["wind"]
    assert set(corridor["frames"][0]["rain"]) == {0.2}
    assert set(corridor["frames"][48]["snow"]) == {1.0}
    corridor_calls = list(upstream.calls)[route_points:]
    sites = [point for call in corridor_calls for point in requested_points(call.request)]
    assert len(set(sites)) == len(sites) == corridor["siteCount"] <= views.MAX_CORRIDOR_SITES
    assert len(corridor_calls) < len(sites)
    assert len(response.content) < 150_000


def test_corridor_timeout_preserves_routing_payload_and_rec_does_not_change(mocked_services):
    result = {
        "routes": [],
        "warnings": [],
        "corridor": None,
        "recommendation": {"routeId": "route-1"},
    }
    views.add_weather_corridor(result, time.monotonic() - 1)
    assert result["corridor"] is None
    assert result["recommendation"]["routeId"] == "route-1"
    assert result["warnings"][0]["code"] == "corridor_timeout"
    assert not mocked_services.calls


@pytest.mark.parametrize("spacing", [10, 25, 50])
def test_long_trip_uses_real_intervals_and_reuses_forecasts_across_analyses(
    client, mocked_services, spacing
):
    points = [
        (-97.13, 32.74),
        (-94.08, 33.43),
        (-92.29, 34.74),
        (-90.05, 35.15),
        (-87.03, 35.79),
        (-86.78, 36.16),
    ]
    alternate = points.copy()
    alternate[2] = (-92.29, 34.94)
    departure = (NOW + timedelta(hours=1)).replace(second=0, microsecond=0)
    geocode_pair(mocked_services, origin=points[0], destination=points[-1])
    provider(
        mocked_services,
        "routing",
        {
            "routes": [
                {"id": "first", "sections": [section(points, departure)]},
                {"id": "second", "sections": [section(alternate, departure)]},
            ]
        },
    )
    meteo = mocked_services.get(URL).mock(side_effect=forecast_response)
    fields = {**trip_fields(departure), "spacingMiles": str(spacing), "includeCorridor": "1"}
    result = post(client, fields)
    assert result.status_code == 200
    data = result.json()
    assert len(data["routes"]) == 2
    for route in data["routes"]:
        assert 600 < route["distanceM"] / views.METRES_PER_MILE < 750
        checkpoints = route["checkpoints"]
        assert len(checkpoints) <= views.MAX_CHECKPOINTS
        assert checkpoints[1]["distanceM"] == pytest.approx(spacing * views.METRES_PER_MILE)
        assert checkpoints[-1]["distanceM"] == route["distanceM"]
        assert checkpoints[0]["eta"] < checkpoints[-1]["eta"]
        assert route["riskSummary"]["weatherCoveragePercent"] == 100
    assert data["recommendation"]["routeId"]
    assert len(data["corridor"]["frames"]) == 49
    charged = [point for call in meteo.calls for point in requested_points(call.request)]
    assert len(set(charged)) <= views.MAX_WEATHER_POINTS
    assert all(len(requested_points(call.request)) <= 20 for call in meteo.calls)
    before = meteo.call_count
    assert post(client, fields).json()["recommendation"] == data["recommendation"]
    assert meteo.call_count == before
