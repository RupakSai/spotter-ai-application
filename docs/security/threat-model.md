# Threat model

Assets include HERE credentials, MapTiler quota, provider budgets, address and trip data, code and dependencies, and recommendation integrity. Browser input and external responses are untrusted. The backend, browser, ingress and provider networks are separate trust boundaries. Phase 2 exposes no-store health, suggestions and route analysis. Forecast and deployed ingress controls remain release requirements.

| Threat | Controls and verification |
| --- | --- |
| Server API key exposure | Set runtime-only secrets in the backend environment. Test built artifacts and public module delivery for forbidden variables. Vite disables automatic env prefixes and maps exactly one browser key. Restrict MapTiler origins and separate keys where possible. |
| SQL injection | No database in Phase 1. Use parameterized ORM queries if a database is later justified. Never interpolate requests into SQL. |
| XSS | React renders provider labels as text. Checkpoint details use React elements. A test covers literal markup in location labels. The production build restricts scripts to same-origin assets and network connections to the same origin and MapTiler. MapLibre uses a same-origin worker, while the style policy permits inline presentation values. |
| CSRF | Route analysis uses Django CSRF middleware. Suggestions issue the cookie. The POST request requires the token and Django's same-origin checks. Offline tests cover missing tokens, invalid origins, and successful same-origin requests. |
| CORS misconfiguration | Prefer a same-origin proxy. Add no global CORS rule. If a separate browser origin becomes necessary, explicitly allow known origins and methods and verify preflight behavior. |
| SSRF | Allowlist fixed HTTPS origins and paths. Never accept caller-supplied provider URLs or follow upstream redirects. Pass encoded query parameters, validate every configured origin and keep egress scoped where available. |
| API abuse, rate limiting and costly upstream use | Apply ingress limits, debounce suggestions, and use an atomic shared limiter to reserve weighted provider costs before work. Account for weather sites over HTTP request count, enforce global and per-client windows and validate handling of 429 and quota exhaustion. Ignore untrusted forwarded client addresses. |
| Denial of service and input validation | Reject oversized or malformed bodies, invalid numerics, ambiguous dates, unsupported locations and oversized routes. Bound provider bytes, geometry vertices, points, time and outbound concurrency. Return structured errors and allow trusted infrastructure to impose a hard body limit. |
| Dependency vulnerabilities and supply-chain risks | Lock dependencies, use a supported runtime and the project venv, audit npm and Python locks, review changes and scan for vulnerable and suspicious code. Use least-privilege CI environments. Pin approved CI actions when introduced. |
| Sensitive logging and disclosure | Do not log keys, URLs carrying keys, raw addresses, coordinates supplied by users, or raw provider responses. Record an opaque request ID, operation, status class, durations and counts. Verify media and errors also contain no credentials. |
| Git secret leakage | Ignore real env files, the private PDF and probe outputs. Check the index, scan staged changes and scan reachable history. When leakage is confirmed, revoke or rotate first and coordinate remediation before any history rewrite. |
| Insecure production defaults | Require a secret and explicit hosts, keep debug off, redirect to HTTPS, use secure cookies and verify forwarded scheme handling and HSTS. Disable admin, auth, debug endpoints and the browsable API when unused. |
| Cache poisoning | Canonical keys include provider, variables, validated coordinates, window, model and schema version. Validate normalized data before insertion, cap TTL and payload size and keep cache isolated from input and secret configuration. |
| Unsafe recommendation | Validate units, timestamps, returned geometry and restrictions. Forbid recommendation with No Travel, critical truck notices or insufficient weather coverage. Distinguish weather at arrival from the corridor's fixed-time forecast. Test boundary, expiry and partial-route behavior. |

## Initial budgets for later implementation

| Control | Starting point |
| --- | --- |
| Ingress | 16 KiB body. Five suggestions per response, query/address up to 128 chars, provider IDs up to 256 chars. |
| Routing | One routing request per analysis, no more than three returned options. Start with a 750-mile maximum per route and a maximum of 80 checkpoints per route. Apply an upfront straight-line bound before expensive provider work and a road-miles bound after routing. |
| Weather | Cap at 300 unique sites per analysis across routes and overlay. Reserve checkpoint sites first. The overlay can use up to 96 remaining sites and no more than 3,600 grid cells in its bounding box. Batch within the URL budget with at most three concurrent calls. Slider movement uses the returned snapshot locally. |
| Transport | HERE uses HTTPS with certificate verification, 2 s connect, 5 s socket read and a shared 10 s budget checked across calls and response chunks. One retry is allowed after a connection timeout. Cap upstream identity-encoded JSON at 256 KiB for location calls and 4 MiB for routing. Enforce a hard 12 s request deadline at ingress where available. |
| Output and quotas | Target at most 1.5 MB for a bounded analysis. Configure per-provider global window budgets below account limits and test limits end to end before release. Treat temporary errors and quota exhaustion as unavailable. |

Phase 2 implements form and query limits, route size limits, no-store responses, a 1.5 MB output ceiling, and HERE quota counters. Local mode uses a development cache and the socket peer. Production requires a shared TLS Redis backend, explicitly configured second/minute/day budgets, verified TLS, and no cache retry. Reserve quota for each outbound attempt and fail closed when the limiter is unavailable. Use a dedicated, non-evicting quota store. Fixed windows can burst at boundaries, so set safety margins and use ingress per-client limits. Behind a proxy, apply actual per-client enforcement there. Keep private query strings out of edge access logs. Weather budgets and hosted controls still need deployment verification. Subdomain HSTS and preload depend on the chosen production domain.

## Phase 3 weather controls

- Open-Meteo receives only validated, rounded coordinates and a bounded UTC range. The app allowlists one HTTPS origin, verifies TLS, blocks redirects and validates response location proximity, unit labels, timestamp alignment and numeric bounds.
- A forecast request covers at most 300 unique sites per analysis. Each site consumes quota per attempt across the minute, hour and day counters. A 429 sets a short cooldown. Concurrency, payload sizes and deadline checks apply independently of the provider accounting. The production quota store remains a deployment prerequisite.
- Bounded forecast cache entries carry their schema, coordinate, time coverage and retrieval time. A short lease reduces duplicate fetches. Cache failure can reduce reuse, while quota counter failure stops new outbound calls. Stale or missing forecasts and unreliable ETA matches cannot make a route eligible.
