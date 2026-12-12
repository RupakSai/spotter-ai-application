from datetime import UTC, datetime, timedelta
from decimal import Decimal
from fractions import Fraction

import pytest

from spotter import views

ZERO = Fraction(0)
Risk = views.Risk
CLEAR = views.WeatherValues(ZERO, ZERO, ZERO)
LOAD = Decimal("12000")


def measurements(*, wind="0", rain="0", snow="0"):
    return views.WeatherValues(Fraction(wind), Fraction(rain), Fraction(snow))


@pytest.mark.parametrize(
    ("field", "threshold", "levels"),
    [
        ("wind", "25", (Risk.LOW, Risk.MODERATE, Risk.MODERATE)),
        ("wind", "35", (Risk.MODERATE, Risk.HIGH, Risk.HIGH)),
        ("wind", "45", (Risk.HIGH, Risk.SEVERE, Risk.SEVERE)),
        ("wind", "55", (Risk.SEVERE, Risk.NO_TRAVEL, Risk.NO_TRAVEL)),
        ("rain", "0.10", (Risk.LOW, Risk.MODERATE, Risk.MODERATE)),
        ("rain", "0.25", (Risk.MODERATE, Risk.HIGH, Risk.HIGH)),
        ("rain", "0.50", (Risk.HIGH, Risk.SEVERE, Risk.SEVERE)),
        ("rain", "1.00", (Risk.SEVERE, Risk.SEVERE, Risk.NO_TRAVEL)),
        ("snow", "0.5", (Risk.LOW, Risk.MODERATE, Risk.MODERATE)),
        ("snow", "1.0", (Risk.MODERATE, Risk.HIGH, Risk.HIGH)),
        ("snow", "2.0", (Risk.HIGH, Risk.SEVERE, Risk.SEVERE)),
        ("snow", "3.0", (Risk.SEVERE, Risk.SEVERE, Risk.NO_TRAVEL)),
    ],
)
def test_threshold_exact_and_adjacent_decimals(field, threshold, levels):
    for delta, expected in zip(("-0.000001", "0", "0.000001"), levels, strict=True):
        value = Decimal(threshold) + Decimal(delta)
        weather = measurements(**{field: value})
        assert views.classify_risk(weather, LOAD).risk == expected


@pytest.mark.parametrize(
    ("speed", "load", "risk", "factor"),
    [
        ("45", "30000", Risk.SEVERE, None),
        ("45", "30000.001", Risk.NO_TRAVEL, "wind_load_above_30000"),
        ("54.999", "30000.001", Risk.NO_TRAVEL, "wind_load_above_30000"),
        ("35", "40000", Risk.HIGH, None),
        ("35", "40000.001", Risk.SEVERE, "wind_load_above_40000"),
        ("44.999", "40000.001", Risk.SEVERE, "wind_load_above_40000"),
        ("55", "0", Risk.NO_TRAVEL, None),
        ("55", "80000", Risk.NO_TRAVEL, None),
        ("34.999", "40000.001", Risk.MODERATE, None),
    ],
)
def test_strict_load_rules(speed, load, risk, factor):
    assessment = views.classify_risk(measurements(wind=speed), Decimal(load))
    assert assessment.risk == risk
    triggers = [name for name, _ in assessment.factors if name.startswith("wind_load_")]
    assert triggers == ([factor] if factor else [])


def test_highest_condition_wins_and_extreme_values_remain_no_travel():
    weather = measurements(wind="40", rain="0.35", snow="2.5")
    assessment = views.classify_risk(weather, LOAD)
    assert assessment.risk == Risk.SEVERE
    assert assessment.factors == (("wind", Risk.HIGH), ("rain", Risk.HIGH), ("snow", Risk.SEVERE))
    extreme = measurements(wind="150", rain="8", snow="200")
    assert views.classify_risk(extreme, LOAD).risk == Risk.NO_TRAVEL


@pytest.mark.parametrize("invalid", [None, Fraction(-1), float("nan"), float("inf"), "25"])
def test_invalid_measurement_makes_combined_risk_unknown_even_with_known_severe(invalid):
    weather = views.WeatherValues(invalid, Fraction("0.7"), ZERO)
    assessment = views.classify_risk(weather, LOAD)
    assert not weather.complete
    assert assessment.risk is None
    assert assessment.observed == Risk.SEVERE


def test_no_travel_is_definitive_even_when_a_measurement_is_missing():
    weather = views.WeatherValues(Fraction(55), None, ZERO)
    assessment = views.classify_risk(weather, LOAD)
    assert assessment.risk == Risk.NO_TRAVEL
    result = views.CheckpointWeather(weather, assessment, "weather_partial")
    assert "wind speed" in views.risk_explanation(result)
    assert "missing" in views.risk_explanation(result)


@pytest.mark.parametrize("no_travel_at_origin", [True, False])
def test_known_no_travel_counts_the_final_or_initial_partial_segment(no_travel_at_origin):
    no_travel = views.WeatherValues(Fraction(55), None, ZERO)
    unknown = views.WeatherValues()
    observations = (no_travel, unknown) if no_travel_at_origin else (unknown, no_travel)
    results = [
        views.CheckpointWeather(value, views.classify_risk(value, LOAD), "weather_partial")
        for value in observations
    ]
    totals, segments = views.weather_mileage([{"distanceM": 0}, {"distanceM": 875.125}], results)
    assert totals[Risk.NO_TRAVEL] == 875_125
    assert totals[None] == 0
    assert segments[0]["risk"] == "no_travel"


def test_mileage_uses_each_actual_interval_and_both_endpoints():
    weather = [
        measurements(wind="45"),
        measurements(wind="27"),
        CLEAR,
        measurements(wind="36"),
        measurements(wind="59"),
    ]
    points = [{"distanceM": value} for value in (0, 16100, 29000.5, 41000, 41500)]
    results = [
        views.CheckpointWeather(value, views.classify_risk(value, LOAD)) for value in weather
    ]
    counts, segments = views.weather_mileage(points, results)
    assert counts == {
        Risk.LOW: 0,
        Risk.MODERATE: 12_900_500,
        Risk.HIGH: 11_999_500,
        Risk.SEVERE: 16_100_000,
        Risk.NO_TRAVEL: 500_000,
        None: 0,
    }
    assert [segment["risk"] for segment in segments] == ["severe", "moderate", "high", "no_travel"]
    assert [segment["fromCheckpoint"] for segment in segments] == [0, 1, 2, 3]
    assert segments[-1]["distanceM"] == 500
    assert sum(counts.values()) == 41_500_000


def test_route_summary_is_distance_weighted_and_incomplete_coverage_has_no_average():
    now = datetime(2026, 12, 12, 8, tzinfo=UTC)
    hours = views.utc_hours(now, now)
    weather = [CLEAR, measurements(wind="25"), measurements(wind="45")]
    points = [(0.0, 0.0), (0.0, 0.01), (0.0, 0.02)]
    timings = [views.CheckpointTiming(point, now, hours) for point in points]
    route = {
        "id": "route-1",
        "distanceM": 16000,
        "durationS": 1000,
        "eligibility": {"reasons": []},
        "checkpoints": [{"distanceM": distance} for distance in (0, 1000, 16000)],
    }
    forecasts = {
        point: views.ForecastSeries(point, hours, now, {hours.start: value})
        for point, value in zip(points, weather, strict=True)
    }
    profile = views.assess_route(route, 1, timings, views.ForecastBatch(forecasts, {}), LOAD, now)
    assert profile.average == Fraction(46, 16)
    assert route["riskSummary"]["weatherCoveragePercent"] == 100
    assert route["riskSummary"]["maximumRisk"] == "severe"
    assert route["riskSummary"]["severeM"] == 15000
    assert route["riskSummary"]["moderateM"] == 1000
    assert route["riskSummary"]["averageRisk"] == 2.875
    assert route["eligibility"]["eligible"]
    forecasts.pop(points[-1])
    profile = views.assess_route(route, 1, timings, views.ForecastBatch(forecasts, {}), LOAD, now)
    assert profile.average is None
    assert route["riskSummary"]["weatherCoveragePercent"] == 6.25
    assert route["riskSummary"]["unknownM"] + route["riskSummary"]["moderateM"] == 16000
    assert route["riskSegments"][-1]["risk"] == "unknown"
    assert route["eligibility"]["reasons"] == ["insufficient_weather_coverage"]


def ranked(position, *, severe=0, high=0, avg=1, secs=600, exclusions=()):
    return views.RankedRoute(
        f"id-{position}",
        position,
        severe,
        high,
        Fraction(avg) if avg is not None else None,
        secs,
        exclusions,
    )


@pytest.mark.parametrize(
    ("winner", "loser", "reason", "details"),
    [
        (
            ranked(2, high=100000000, avg="2.1", secs=2400),
            ranked(1, severe=40233600, secs=300),
            "fewest_severe_miles",
            ("25.0 fewer Severe miles", "adding 35.0 minutes"),
        ),
        (
            ranked(2, severe=4, avg=2, secs=1200),
            ranked(1, severe=4, high=64373760),
            "fewest_high_miles",
            ("40.0 fewer High-risk miles", "adding 10.0 minutes"),
        ),
        (
            ranked(2, avg="0.92", secs=660),
            ranked(1, avg="1.04"),
            "lowest_average_risk",
            ("0.12 lower", "adding 1.0 minutes"),
        ),
        (ranked(2, secs=780), ranked(1, secs=1200), "shortest_travel_time", ("7.0 minutes less",)),
    ],
)
def test_exact_priority_and_explanations(winner, loser, reason, details):
    rec = views.recommend_route([loser, winner])
    assert rec["routeId"] == winner.id
    assert rec["reason"] == reason
    assert all(detail in rec["explanation"] for detail in details)


def test_tie_break_uses_provider_order_even_when_ids_are_lexically_reversed():
    first, second = ranked(10), ranked(2)
    rec = views.recommend_route([first, second])
    assert rec["routeId"] == first.id
    assert rec["reason"] == "provider_order_tie"
    assert "tie on all ranking criteria" in rec["explanation"]


def test_rank_does_not_round_scores_before_comparison():
    best = ranked(2, avg=Fraction(1000000, 1000001), secs=601)
    worse = ranked(1, avg=1)
    rec = views.recommend_route([worse, best])
    assert rec["routeId"] == best.id
    assert "less than 0.01 lower" in rec["explanation"]


def test_ineligible_routes_are_never_ranked_and_all_exclusions_are_explained():
    blocked = [
        ranked(1, secs=100, exclusions=("no_travel",)),
        ranked(2, secs=100, exclusions=("critical_routing_notice",)),
        ranked(3, avg=None, exclusions=("insufficient_weather_coverage", "unreliable_eta")),
    ]
    rec = views.recommend_route(blocked)
    assert rec["routeId"] is None and rec["reason"] == "no_eligible_routes"
    for reason in (
        "No Travel conditions",
        "critical truck restrictions",
        "incomplete weather coverage",
        "unreliable checkpoint timing",
    ):
        assert reason in rec["explanation"]
    rec = views.recommend_route([*blocked, ranked(4, secs=900)])
    assert rec["routeId"] == "id-4" and rec["reason"] == "only_eligible_route"
    assert "only option" in rec["explanation"]
    assert views.recommend_route([])["routeId"] is None


def test_rank_requires_complete_average():
    with pytest.raises(ValueError, match="incomplete coverage"):
        ranked(1, avg=None).rank()


def test_section_based_eta_requires_a_weather_stable_plausible_window():
    early = datetime(2026, 12, 12, 8, 5, tzinfo=UTC)
    eta, late = early + timedelta(minutes=20), early + timedelta(minutes=40)
    hours = views.utc_hours(early, late)
    series = views.ForecastSeries(
        (1.0, 2.0),
        hours,
        early,
        {
            hours.start: measurements(wind="20"),
            hours.end: measurements(wind="30"),
        },
    )
    batch = views.ForecastBatch({series.point: series}, {})
    timing = views.CheckpointTiming(series.point, eta, hours, (early, late))
    assert views.evaluate_checkpoint(timing, batch, LOAD, early).issue == "weather_eta_unreliable"
    series.hours[hours.start] = measurements(wind="26")
    match = views.evaluate_checkpoint(timing, batch, LOAD, early)
    assert match.issue is None and match.assessment.risk == Risk.MODERATE
    series.hours.pop(hours.end)
    assert views.evaluate_checkpoint(timing, batch, LOAD, early).issue == "weather_missing"


def test_partial_low_weather_does_not_become_a_confirmed_route_maximum():
    now = datetime(2026, 12, 12, 8, tzinfo=UTC)
    hours = views.utc_hours(now, now)
    position = (0.0, 0.0)
    timing = views.CheckpointTiming(position, now, hours)
    series = views.ForecastSeries(
        position,
        hours,
        now,
        {
            hours.start: views.WeatherValues(
                Fraction(0),
                Fraction(0),
                None,
            )
        },
    )
    route = {
        "id": "r",
        "distanceM": 1000,
        "durationS": 120,
        "eligibility": {"reasons": []},
        "checkpoints": [{"distanceM": 0}, {"distanceM": 1000}],
    }
    views.assess_route(
        route, 1, [timing, timing], views.ForecastBatch({position: series}, {}), LOAD, now
    )
    assert route["riskSummary"]["maximumRisk"] == "unknown"
    assert route["riskSummary"]["unknownM"] == 1000
    assert route["riskSummary"]["averageRisk"] is None
