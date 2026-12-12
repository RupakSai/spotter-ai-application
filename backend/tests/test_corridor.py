import math
from datetime import UTC, datetime, timedelta
from fractions import Fraction

from spotter import views

SHORT = [(-77.04, 38.91), (-76.84, 39.08), (-76.61, 39.29)]
LONG = [
    (-97.13, 32.74),
    (-94.08, 33.43),
    (-92.29, 34.74),
    (-90.05, 35.15),
    (-87.03, 35.79),
    (-86.78, 36.16),
]


def route(line):
    return {"geometry": {"type": "LineString", "coordinates": line}}


def test_corridor_covers_roads_and_lateral_cells_without_adding_overlap_weight():
    grid = views.build_corridor_grid([route(SHORT)], 96)
    assert grid is not None
    assert views.build_corridor_grid([route(SHORT)] * 3, 96) == grid
    assert len(grid.sites) == len(set(grid.sites))
    assert len(grid.sites) > len(SHORT)
    assert len(grid.cells) < grid.columns * grid.rows or grid.rows >= 2
    assert all(0 <= corner < len(grid.sites) for cell in grid.cells for corner in cell[2:])
    min_lon, min_lat, max_lon, max_lat = grid.bounds
    assert min_lon < min(p[0] for p in SHORT) < max_lon
    assert min_lat < min(p[1] for p in SHORT) < max_lat
    assert max_lat > max(p[1] for p in SHORT)


def test_long_corridor_adapts_to_budget_and_includes_shared_and_divergent_sections():
    alternative = LONG[:2] + [(-92.0, 33.7), (-89.8, 34.2), (-87.1, 35.1), LONG[-1]]
    grid = views.build_corridor_grid([route(LONG), route(alternative)], 60)
    assert grid is not None
    assert len(grid.sites) <= 60
    assert grid.spacing_km > views.CORRIDOR_INITIAL_SPACING_M / 1000
    left, bottom, right, top = grid.bounds
    x_min, y_min = views.TO_MERCATOR.transform(left, bottom)
    x_max, y_max = views.TO_MERCATOR.transform(right, top)
    covered = {(column, row) for column, row, *_ in grid.cells}
    for point in (*LONG, *alternative):
        x, y = views.TO_MERCATOR.transform(*point)
        column = math.floor((x - x_min) / (x_max - x_min) * grid.columns)
        row = math.floor((y_max - y) / (y_max - y_min) * grid.rows)
        assert (column, row) in covered


def test_multiline_corridor_does_not_bridge_unrelated_seams():
    second = [(-75.6, 38.9), (-75.4, 39.1)]
    grid = views.build_corridor_grid(
        [
            {
                "geometry": {
                    "type": "MultiLineString",
                    "coordinates": [SHORT, second],
                }
            }
        ],
        96,
    )
    assert grid is not None
    assert len(grid.cells) < grid.columns * grid.rows
    assert views.build_corridor_grid([route(SHORT)], 3) is None
    assert views.build_corridor_grid([route([(170.0, 60.0), (-170.0, 60.1)])], 32) is None


def test_corridor_frames_preserve_normalized_values_and_missing_coverage():
    date = datetime(2026, 12, 12, 8, tzinfo=UTC)
    timestamp = int(date.timestamp())
    sites = ((-76.6, 39.3), (-76.7, 39.3))
    end = int((date + timedelta(hours=48)).timestamp())
    data = views.ForecastSeries(
        sites[0],
        views.HourWindow(timestamp, end),
        date,
        {
            timestamp: views.WeatherValues(Fraction(0), Fraction(0), None),
            end: views.WeatherValues(Fraction("33.31"), Fraction("0.275"), Fraction("2.5")),
        },
    )
    frames = views.corridor_frames(sites, {sites[0]: data}, timestamp)
    assert len(frames) == 49
    assert frames[0] == {"wind": [0, None], "rain": [0, None], "snow": [None, None]}
    assert frames[1]["wind"] == [None, None]
    assert frames[48] == {"wind": [33.3, None], "rain": [0.275, None], "snow": [2.5, None]}
