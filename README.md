# Routecast

Routecast is a weather-aware truck route planner. It compares truck routes using forecast conditions at the truck's estimated arrival at each checkpoint. A separate map overlay shows wind, rain and snowfall across the route corridor for the next 48 hours.

**Live application** · [Routecast](https://routecast-weather-routing.vercel.app/)

Try Richmond, VA to Baltimore, MD with a departure 30–60 minutes ahead, 35,000 lb of cargo and 25-mile checkpoints. The hosted app uses live HERE and Open-Meteo data. The automated suite uses deterministic fixtures.

## Features

- Address suggestions and resolution, with departure interpreted in the origin's time zone. Cargo is entered in pounds.
- Up to three distinct HERE truck routes. Alternatives include arrival time, risk mileage, forecast coverage and truck notices.
- Checkpoints at 10, 25 or 50 miles, with estimates based on provider section and span timings. Each checkpoint uses the weather forecast for its own ETA.
- A MapLibre route and checkpoint map with 49 preloaded forecast frames. Inspect wind, rain and snowfall from +0 to +48 hours without rerunning the trip or changing its recommendation.

## Run locally

Use Python 3.12 and Node 24 LTS. With nvm, `nvm install && nvm use` selects the version in `.nvmrc`. Use npm 11.10 or later when updating dependencies to enforce the release-age policy.

Start Django from the repository root:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt -r backend/requirements-dev.txt
DJANGO_DEBUG=1 HERE_LIVE_ENABLED=0 OPEN_METEO_LIVE_ENABLED=0 \
  python backend/manage.py runserver 127.0.0.1:8000
```

Run Vite in a second terminal:

```sh
cd frontend
npm ci
npm run dev
```

Open the workspace at [localhost:5173](http://127.0.0.1:5173/). Vite proxies `/api/` to Django. Health checks, builds and offline tests require no provider credentials. Configure local live providers only after reviewing the [provider gate](docs/api-validation.md).

### Environment

| Setting | Purpose |
| --- | --- |
| `MAPTILER_API_KEY` | Browser key. Vite reads the repository-root `.env` locally and maps only this value into the bundle. Allow only the intended hostnames in MapTiler. |
| `HERE_API_KEY`, `HERE_LIVE_ENABLED` | Server-side routing and location credential plus its explicit enable flag. |
| `HERE_CALLS_PER_SECOND`, `HERE_CALLS_PER_MINUTE`, `HERE_CALLS_PER_DAY`, `HERE_CALLS_PER_MONTH`, `HERE_ROUTE_REQUEST_UNITS` | Shared HERE reservation ceilings and the verified cost weight of a truck routing request. |
| `OPEN_METEO_BASE_URL`, `OPEN_METEO_LIVE_ENABLED`, `OPEN_METEO_SITES_PER_MINUTE`, `OPEN_METEO_SITES_PER_HOUR`, `OPEN_METEO_SITES_PER_DAY` | Forecast endpoint, enable flag and site-weighted caps. The backend accepts the allowlisted HTTPS Open-Meteo endpoint. |
| `HERE_RATE_LIMIT_REDIS_URL` | Dedicated shared TLS Redis URL for both providers and metered API admission. Required for live production. |
| `DJANGO_SECRET_KEY`, `DJANGO_ALLOWED_HOSTS`, `DJANGO_CSRF_TRUSTED_ORIGINS`, `DJANGO_TRUST_PROXY_SSL_HEADER` | Server-only secret, exact hosts and origins, and explicit trust for a verified TLS ingress. Production uses `DJANGO_DEBUG=0`. |

Django reads the process environment. Use the placeholders in [.env.example](.env.example) as a reference and keep real values out of Git.

## Routing and weather

| Condition | Low | Moderate | High | Severe | No Travel |
| --- | --- | --- | --- | --- | --- |
| Wind, mph | below 25 | 25 to below 35 | 35 to below 45 | 45 to below 55 | 55 or above |
| Rain, in/hr | below 0.10 | 0.10 to below 0.25 | 0.25 to below 0.50 | 0.50–1.00 | above 1.00 |
| Snow, in/hr | below 0.5 | 0.5 to below 1 | 1 to below 2 | 2–3 | above 3 |

Wind from 45 to below 55 mph is No Travel for cargo above 30,000 lb. Wind from 35 to below 45 mph is at least Severe for cargo above 40,000 lb. The highest applicable risk wins. Cargo weight affects weather risk. HERE uses its default vehicle profile for road restrictions.

Django excludes routes with No Travel, critical truck notices, incomplete weather coverage or unreliable ETA matching. It orders eligible routes by **fewest Severe miles → fewest High miles → lowest distance-weighted average risk → shortest travel time**. Routing, weather and timing estimates support comparison and can change during a trip.

The backend interpolates wind at the ETA, uses precipitation from the hourly interval ending at the forecast timestamp, and includes the final partial checkpoint interval in mileage. The overlay interpolates individual forecast variables inside a buffered union of the returned routes. Missing cells are marked and shared roads do not amplify the colours.

## Architecture and verification

`frontend/` contains React, TypeScript, Vite, MapLibre and browser tests. `backend/` contains function-based Django views, the provider adapters, quota and forecast logic, and offline Python tests. `docs/` records the API, design decisions, release checks and walkthrough.

Vercel serves the Vite build and rewrites `/api/` to the Django project on the same browser origin. The overlay reuses its raster buffer and clip path. Weather calls batch and deduplicate coordinates and reuse fresh data. Explicit request, geometry, deadline and response limits bound the work. Production uses CSRF, restricted browser origins, a Content Security Policy and fail-closed shared quotas on Upstash Redis over TLS. [Architecture](docs/architecture.md) · [Security](SECURITY.md)

```sh
# In backend/, with the Python virtual environment active
DJANGO_DEBUG=1 pytest --cov=spotter.views --cov-branch --cov-fail-under=90
ruff check .
ruff format --check .
python -m pip check
pip-audit -r requirements.txt -r requirements-dev.txt
bandit -r spotter manage.py

# In frontend/
npm ci
npm test -- --coverage
npm run lint
npm run format:check
npm run build
npx playwright install chromium
MAPTILER_API_KEY=fixture-basemap-key npm run build
ROUTECAST_PREVIEW=1 npm run test:browser
npm audit --audit-level=low
```

The second build uses a dummy basemap value so Playwright can intercept style and tile requests. Use the regular build for an actual deployment.

The demo supports US locations and routes up to 750 miles. Provider availability, route count, time-zone boundaries and forecast coverage can affect results. The corridor is a coarse model visualization. Narrow local weather effects can fall between samples.

Roads and locations use [HERE](https://www.here.com/). Basemap credits appear on the map for [MapTiler](https://www.maptiler.com/) and OpenStreetMap contributors. Weather is from [Open-Meteo](https://open-meteo.com/en/licence) and is converted, interpolated and summarized by Routecast.

[Requirements](REQUIREMENTS.md) · [Provider verification](docs/api-validation.md) · [Walkthrough](docs/walkthrough.md) · [Roadmap](PLAN.md)
