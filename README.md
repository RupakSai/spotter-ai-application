# Spotter truck routing assessment

A weather-aware trip planner with a React/TypeScript frontend and Django REST API. Phase 1 includes the local app foundation and a live health check. Routing, forecasts, risk scoring and the interactive map follow in the authorized phases.

## Run locally

Use Python 3.12 and Node 24 LTS. The current Node patch is pinned in .nvmrc. Use `nvm install && nvm use` if nvm is available. To leave a global Node installation untouched, use a project-local runtime from the repository root:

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

Open [the local app](http://127.0.0.1:5173/) and check for “Routing API connected.” Vite proxies /api/ to [Django's health endpoint](http://127.0.0.1:8000/api/health/). This check needs no database or provider keys.

## Environment

Keep existing .env files private and intact. If starting without one, use .env.example as a reference and set only the variables needed. Django reads process environment settings. Set DJANGO_DEBUG=1 only for local development. When debug is off, Django requires a strong DJANGO_SECRET_KEY and explicit DJANGO_ALLOWED_HOSTS. Turn on DJANGO_TRUST_PROXY_SSL_HEADER only once the ingress is confirmed to sanitize and set the forwarded scheme.

Vite loads the repository's MapTiler variable into the explicit browser definition. HERE credentials and the Open-Meteo URL stay server-side when those integrations are added. The Phase 1 app can build and run without configured keys.

## Checks

From backend/ with the virtual environment active:

```sh
DJANGO_DEBUG=1 pytest
ruff check .
ruff format --check .
pip-audit -r requirements.txt -r requirements-dev.txt
```

From frontend/ with Node 24 active:

```sh
npm run lint
npm run format:check
npm test
npm run build
npm audit --audit-level=low
```

Run a redacted secret scan over staged changes before committing with `gitleaks git --staged --redact`. Update Python lock files from the input manifests with pip-tools when dependencies change.

## Project documents

- [Requirements](REQUIREMENTS.md)
- [Phase roadmap](PLAN.md)
- [Architecture and API contract](docs/architecture.md)
- [Provider validation](docs/api-validation.md)
- [Security](SECURITY.md) and [threat model](docs/security/threat-model.md)
