# Spotter truck routing assessment

A weather-aware trip planner with a React/TypeScript frontend and Django REST API. The backend resolves locations, analyzes truck routes against arrival-time weather forecasts, and recommends an eligible route. Routecast provides trip planning, route comparisons, and an interactive map with a 0–48 hour wind, rain and snow forecast along all returned routes. Automated tests run offline.

## Run locally

Use Python 3.12 and Node 24 LTS. The current Node patch is pinned in .nvmrc. Use `nvm install && nvm use` if nvm is available. Use npm 11.10 or newer when updating dependencies so npm enforces the seven-day minimum release age. To leave a global Node installation untouched, use a project-local runtime from the repository root:

```sh
npm install --prefix .local/runtime --no-audit --no-fund "node@$(cat .nvmrc)"
export PATH="$PWD/.local/runtime/node_modules/.bin:$PATH"
node --version
```

Start Django from the repository root in one terminal:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt -r backend/requirements-dev.txt
DJANGO_DEBUG=1 python backend/manage.py runserver 127.0.0.1:8000
```

Start Vite from the repository root in a second terminal, with Node 24 selected there too:

```sh
cd frontend
npm ci
npm run dev
```

Open the local app and check for “Service online.” Vite proxies /api/ through to Django. Checking health needs no database or provider keys. [Local app](http://127.0.0.1:5173/) · [Django health](http://127.0.0.1:8000/api/health/)

## Environment

Keep existing .env files private and intact. If starting without one, use .env.example as a reference and set only the variables needed. Django reads process environment settings. Set DJANGO_DEBUG=1 only for local development. When debug is off, Django requires a strong DJANGO_SECRET_KEY and explicit DJANGO_ALLOWED_HOSTS. Turn on DJANGO_TRUST_PROXY_SSL_HEADER only once the ingress is confirmed to sanitize and set the forwarded scheme. If a trusted rewrite changes the upstream host, set DJANGO_CSRF_TRUSTED_ORIGINS to the exact HTTPS browser origin, without a trailing slash.

Vite maps only the MapTiler browser credential. Django reads the HERE key from its process environment. The app builds, serves health, and runs its offline tests without a real key.

Live HERE access defaults to off. The project owner confirmed permission for the assessment. After account metering is verified, supply the key through the private environment, set `HERE_LIVE_ENABLED=1`, and set `HERE_ROUTE_REQUEST_UNITS` to the verified cost of requesting a primary route and two alternatives. Set `HERE_CALLS_PER_SECOND`, `HERE_CALLS_PER_MINUTE`, `HERE_CALLS_PER_DAY` and `HERE_CALLS_PER_MONTH` to safe unit ceilings. The monthly limiter resets at UTC calendar-month boundaries. Provider-enabled production requires a dedicated, shared TLS Redis quota store using a direct `rediss://` URL. [Provider gate](docs/api-validation.md#phases-6-and-7-account-gate)

Django reads `OPEN_METEO_BASE_URL` from its process environment and allows only `https://api.open-meteo.com/v1`. The local default enables forecasts. Production requires `OPEN_METEO_LIVE_ENABLED=1` after terms are confirmed, configured site-unit budgets using `OPEN_METEO_SITES_PER_MINUTE`, `OPEN_METEO_SITES_PER_HOUR`, and `OPEN_METEO_SITES_PER_DAY`, and the shared TLS quota store. `OPEN_METEO_BATCH_SIZE` and `OPEN_METEO_CONCURRENCY` configure bounded transport. Provider failures preserve the routing response and mark affected weather unknown.

The forecast timeline starts at the current UTC forecast hour when analyzed and displays the selected time in the origin zone. Its overlay uses a single time across the map. The recommendation and checkpoint details continue to use forecasts at each estimated arrival. The app displays missing coverage with hatching and a text label. Moving the timeline reads the 49 frames already loaded.

## Checks

From backend/ with the virtual environment active:

```sh
DJANGO_DEBUG=1 pytest --cov=spotter.views --cov-branch --cov-fail-under=90
ruff check .
ruff format --check .
pip-audit -r requirements.txt -r requirements-dev.txt
bandit -r spotter manage.py
```

From frontend/ with Node 24 active:

```sh
npm run lint
npm run format:check
npm test -- --coverage
npm run test:browser
npm run build
npm audit --audit-level=low
```

Run `ROUTECAST_PREVIEW=1 npm run test:browser` after the build to exercise the production headers. The timing tests log the first slider update and warm median, p95 and worst update. The optional capture is separate from the browser suite.

Run a redacted secret scan over staged changes before committing with `gitleaks git --staged --redact`. Update Python lock files from the input manifests with pip-tools when dependencies change.

## Project documents

- [Requirements](REQUIREMENTS.md)
- [Phase roadmap](PLAN.md)
- [Architecture and API contract](docs/architecture.md)
- [Provider validation](docs/api-validation.md)
- [Security](SECURITY.md) and [threat model](docs/security/threat-model.md)
