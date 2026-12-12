from datetime import UTC, datetime, timedelta
from decimal import Decimal

import flexpolyline
import pytest
from pyproj import Geod

from spotter import views
from spotter.views import LocationInput, ProviderDataError, TripInput

GEOD = Geod(ellps="WGS84")
DEPARTURE = datetime.fromisoformat("2026-11-01T01:50:00-04:00")
BEND = [(-83.9, 40.0), (-83.9, 40.2), (-83.5, 40.2), (-83.0, 40.4)]


def encoded(points):
    return flexpolyline.encode([(lat, lng) for lng, lat in points], precision=6)


def length(a, b):
    return round(GEOD.inv(*a, *b)[2])


def section(points, departure, *, seconds=None, before=0, after=0):
    lengths = [length(a, b) for a, b in zip(points, points[1:], strict=False)]
    seconds = seconds if seconds is not None else [length_m // 20 for length_m in lengths]
    travel = {"length": sum(lengths), "duration": sum(seconds)}
    return {
        "departure": {"time": departure.isoformat()},
        "arrival": {"time": (departure + timedelta(seconds=sum(seconds))).isoformat()},
        "summary": {"length": travel["length"], "duration": sum(seconds) + before + after},
        "travelSummary": travel,
        "polyline": encoded(points),
        "spans": [
            {"offset": index, "length": length_m, "duration": seconds[index]}
            for index, length_m in enumerate(lengths)
        ],
        "preActions": [{"action": "wait", "duration": before}] if before else [],
        "postActions": [{"action": "wait", "duration": after}] if after else [],
    }


def trip(departure=DEPARTURE, spacing=10):
    return TripInput(
        LocationInput("origin", "Somewhere", False),
        LocationInput("destination", "Elsewhere", False),
        departure.astimezone(UTC),
        Decimal("35000"),
        spacing,
    )


def result(*sections, departure=DEPARTURE, spacing=10):
    payload = {"routes": [{"id": "synthetic", "sections": sections}]}
    # HERE payloads contain arrays, even when a section list has a single item.
    payload["routes"][0]["sections"] = list(sections)
    return views.normalize_routes(payload, trip(departure, spacing))["routes"][0]


@pytest.mark.parametrize("spacing", [10, 25, 50])
def test_checkpoints_cover_true_road_geometry_and_partial_tail(spacing):
    route = result(section(BEND, DEPARTURE, seconds=[1800, 1200, 1800]), spacing=spacing)
    checkpoints = route["checkpoints"]
    metres = round(spacing * 1609.344, 3)
    assert checkpoints[0]["coordinates"] == list(BEND[0])
    assert checkpoints[-1]["coordinates"] == list(BEND[-1])
    assert checkpoints[1]["distanceM"] == metres
    assert 0 < route["distanceM"] - checkpoints[-2]["distanceM"] < metres
    assert checkpoints[-1]["distanceM"] == route["distanceM"]
    assert checkpoints[1]["etaQuality"] == "span"
    assert checkpoints[0]["eta"] == route["departureAt"]
    assert checkpoints[-1]["eta"] == route["arrivalAt"]
    if spacing == 10:
        assert checkpoints[1]["coordinates"][0] == -83.9
        elapsed = datetime.fromisoformat(checkpoints[1]["eta"]) - DEPARTURE.astimezone(UTC)
        assert elapsed.total_seconds() == pytest.approx(
            16093.44 / length(*BEND[:2]) * 1800, abs=0.001
        )
    assert route["durationS"] == 4800
    assert sorted(point["eta"] for point in checkpoints) == [point["eta"] for point in checkpoints]


@pytest.mark.parametrize(
    "metres,spacing,expected",
    [
        (100, 10, [0, 100]),
        (16093, 10, [0, 16093]),
        (16094, 10, [0, 16094]),
        (80467, 25, [0, 40233.6, 80467]),
        (80468, 50, [0, 80468]),
        (85000, 50, [0, 80467.2, 85000]),
    ],
)
def test_endpoint_tolerance_and_exact_intervals(metres, spacing, expected):
    assert views.checkpoint_distances(metres, spacing) == pytest.approx(expected)


def test_maximum_supported_length_at_all_spacings():
    for spacing in (10, 25, 50):
        distances = views.checkpoint_distances(views.MAX_ROUTE_METRES, spacing)
        assert len(distances) <= 80
        assert distances[-1] == views.MAX_ROUTE_METRES
    # Verify actual long-route placement across a 700-mile synthetic road.
    start = (-97.0, 35.0)
    vertices = [
        start,
        *[GEOD.fwd(*start, 60, miles * 1609.344)[:2] for miles in range(50, 701, 50)],
    ]
    route = result(section(vertices, DEPARTURE), spacing=10)
    assert len(route["checkpoints"]) == 71
    assert route["checkpoints"][-1]["distanceM"] == route["distanceM"]


def test_duplicate_vertices_and_timed_zero_length_span_preserve_dwell():
    points = [BEND[0], BEND[0], BEND[1], BEND[2]]
    route = result(section(points, DEPARTURE, seconds=[300, 1800, 1200]))
    checkpoints = route["checkpoints"]
    assert len(route["geometry"]["coordinates"]) == 3
    assert checkpoints[0]["eta"] == "2026-11-01T05:50:00.000Z"
    elapsed = datetime.fromisoformat(checkpoints[1]["eta"]) - DEPARTURE.astimezone(UTC)
    assert elapsed.total_seconds() == pytest.approx(
        300 + 16093.44 / length(*BEND[:2]) * 1800, abs=0.001
    )


def test_sections_preserve_waits_provider_offsets_and_dst_fallback():
    first = section(BEND[:2], DEPARTURE, seconds=[1200], after=300)
    first["arrival"]["time"] = "2026-11-01T01:10:00-05:00"
    second_start = datetime.fromisoformat("2026-11-01T01:20:00-05:00")
    second = section(BEND[1:3], second_start, seconds=[1800], before=120, after=60)
    second["arrival"]["time"] = "2026-11-01T00:50:00-06:00"
    route = result(first, second)
    assert route["sectionCount"] == 2
    assert route["departureAt"] == "2026-11-01T05:50:00.000Z"
    assert route["arrivalAt"] == "2026-11-01T06:51:00.000Z"
    assert route["durationS"] == 3660
    assert route["geometry"]["type"] == "LineString"
    eta = datetime.fromisoformat(route["checkpoints"][2]["eta"])
    assert (eta - second_start).total_seconds() == pytest.approx(
        (2 * 16093.44 - first["summary"]["length"]) / second["summary"]["length"] * 1800,
        abs=0.001,
    )


@pytest.mark.parametrize(
    ("local_departure", "provider_arrival", "arrival_utc"),
    [
        ("2026-03-08T01:50:00-05:00", "2026-03-08T03:10:00-04:00", "2026-03-08T07:10:00.000Z"),
        ("2026-03-08T23:50:00-04:00", "2026-03-09T00:10:00-04:00", "2026-03-09T04:10:00.000Z"),
        ("2026-06-08T23:50:00-05:00", "2026-06-09T01:10:00-04:00", "2026-06-09T05:10:00.000Z"),
    ],
)
def test_utc_arithmetic_at_spring_dst_midnight_and_offset_transition(
    local_departure,
    provider_arrival,
    arrival_utc,
):
    departure = datetime.fromisoformat(local_departure)
    fixture = section(BEND[:2], departure, seconds=[1200])
    fixture["arrival"]["time"] = provider_arrival
    route = result(fixture, departure=departure)
    assert route["arrivalAt"] == arrival_utc
    assert route["durationS"] == 1200
    assert route["checkpoints"][-1]["eta"] == arrival_utc


@pytest.mark.parametrize("missing", ["all", "duration", "length"])
def test_missing_span_data_is_an_explicit_section_estimate(missing):
    fixture = section(BEND, DEPARTURE)
    if missing == "all":
        fixture.pop("spans")
    else:
        fixture["spans"][0].pop(missing)
    route = result(fixture)
    assert route["etaQuality"] == "section"
    assert route["checkpoints"][1]["etaQuality"] == "section"
    assert "section_eta_estimate" in route["eligibility"]["reasons"]


def test_mixed_span_quality_and_small_geometry_seam():
    first = section(BEND[:2], DEPARTURE, seconds=[1200])
    second = section([(-83.9001, 40.2), BEND[2]], DEPARTURE + timedelta(seconds=1200))
    second["spans"] = []
    route = result(first, second)
    assert route["etaQuality"] == "mixed"
    assert route["geometry"]["type"] == "MultiLineString"
    assert route["geometry"]["coordinates"][0][-1] == BEND[1]


def test_rounding_reconciles_span_totals_with_provider_schedule():
    fixture = section(BEND, DEPARTURE, seconds=[900, 1200, 1800])
    fixture["spans"][0]["length"] += 1
    fixture["spans"][0]["duration"] -= 1
    route = result(fixture)
    assert route["durationS"] == 3900 and route["etaQuality"] == "span"
    assert route["distanceM"] == fixture["summary"]["length"]


@pytest.mark.parametrize(
    "defect",
    [
        "missing_summary",
        "bad_shape",
        "bad_offset",
        "repeat_offset",
        "negative_span",
        "inconsistent_span_duration",
        "inconsistent_span_length",
        "inconsistent_summary",
        "bad_time",
        "shifted_time",
        "unexplained_action",
        "wrong_section_length",
        "zero_geometry",
        "zero_duration",
        "bad_section_notice",
    ],
)
def test_reject_inconsistent_or_malformed_route_data(defect):
    fixture = section(BEND, DEPARTURE)
    if defect == "missing_summary":
        fixture.pop("travelSummary")
    elif defect == "bad_shape":
        fixture["polyline"] = "B!"
    elif defect == "bad_offset":
        fixture["spans"][0]["offset"] = 300
    elif defect == "repeat_offset":
        fixture["spans"][1]["offset"] = 0
    elif defect == "negative_span":
        fixture["spans"][0]["duration"] = -1
    elif defect == "inconsistent_span_duration":
        fixture["spans"][0]["duration"] += 300
    elif defect == "inconsistent_span_length":
        fixture["spans"][0]["length"] += 300
    elif defect == "inconsistent_summary":
        fixture["summary"]["length"] -= 4000
    elif defect == "bad_time":
        fixture["departure"]["time"] = "2026-11-01T01:50:00"
    elif defect == "shifted_time":
        fixture = section(BEND, DEPARTURE + timedelta(seconds=10))
    elif defect == "unexplained_action":
        fixture["summary"]["duration"] += 120
    elif defect == "wrong_section_length":
        fixture["summary"]["length"] = fixture["travelSummary"]["length"] = 100
    elif defect == "zero_geometry":
        fixture["polyline"] = encoded([BEND[0], BEND[0]])
    elif defect == "zero_duration":
        fixture["travelSummary"]["duration"] = 0
    else:
        fixture["notices"] = [{"severity": "vague", "code": "whatever"}]
    with pytest.raises(ProviderDataError):
        result(fixture)


@pytest.mark.parametrize("encoded_value", ["B", "Bg", "B" + "l" * 100, "BBAAAA!", "BBAAA", 15])
def test_decoder_rejects_bad_headers_and_unbounded_integers(encoded_value):
    with pytest.raises(ProviderDataError):
        views.decode_geometry(encoded_value, 10)


def test_decoder_enforces_vertex_bound_and_coordinate_range():
    with pytest.raises(ProviderDataError):
        views.decode_geometry(encoded(BEND), max_vertices=2)
    with pytest.raises(ProviderDataError):
        views.decode_geometry(encoded([(0, 97), (0, 98)]), max_vertices=10)


def test_sections_reject_overlapping_times_and_large_geometry_gaps():
    first = section(BEND[:2], DEPARTURE, seconds=[1200])
    overlap = section(BEND[1:], DEPARTURE + timedelta(seconds=1100))
    separated = section(BEND[2:], DEPARTURE + timedelta(seconds=1300))
    for second in (overlap, separated):
        with pytest.raises(ProviderDataError):
            result(first, second)


def test_route_distance_and_checkpoint_limits(monkeypatch):
    end = GEOD.fwd(*BEND[0], 90, 751 * 1609.344)[:2]
    with pytest.raises(views.ApiProblem, match="route_too_long"):
        result(section([BEND[0], end], DEPARTURE))
    monkeypatch.setattr(views, "MAX_CHECKPOINTS", 2)
    with pytest.raises(views.ApiProblem, match="route_too_long"):
        result(section(BEND, DEPARTURE))


def test_reported_movement_span_requires_a_nonzero_road_edge():
    duplicate = section([BEND[0], BEND[0], BEND[1]], DEPARTURE, seconds=[0, 1200])
    duplicate["spans"][0]["length"] = 1
    duplicate["spans"][1]["length"] -= 1
    with pytest.raises(ProviderDataError):
        result(duplicate)


def test_missing_span_data_does_not_hide_invalid_values_elsewhere():
    fixture = section(BEND, DEPARTURE)
    fixture["spans"][0].pop("duration")
    fixture["spans"][1]["length"] = -1
    with pytest.raises(ProviderDataError):
        result(fixture)


def test_impossible_provider_date_with_wait_is_reported_as_bad_route_data():
    earliest = datetime.min.replace(tzinfo=UTC)
    with pytest.raises(ProviderDataError):
        result(section(BEND, earliest, before=60))


@pytest.mark.parametrize("miles", [0.1, 50])
def test_short_or_exact_length_route_gets_only_two_endpoints(miles):
    end = GEOD.fwd(*BEND[0], 90, miles * 1609.344)[:2]
    route = result(section([BEND[0], end], DEPARTURE), spacing=50)
    assert len(route["checkpoints"]) == 2
    assert route["checkpoints"][0]["distanceM"] == 0
    assert route["checkpoints"][1]["distanceM"] == route["distanceM"]
    assert route["checkpoints"][1]["eta"] == route["arrivalAt"]
