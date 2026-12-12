# Implementation roadmap

Each phase requires explicit authorization. Phases 1–7 are complete. The owner confirmed HERE usage permission. Live calls remain gated on account quotas and alternative-route metering.

| Phase | Scope | Exit evidence |
| --- | --- | --- |
| 1. Architecture and API validation | Read assessment, trace requirements, inspect provider terms and live responses, establish local scaffold and security plan | Sanitized findings, running health check, baseline lint, tests and audits |
| 2. Backend and routing integration | Validate form fields, implement suggestions/address resolution and normalized truck routing, adapt HERE spans, derive route geometry, distances and checkpoint ETAs | Offline recorded-shape or synthetic boundary tests using no licensed payloads in Git, plus a bounded authorized smoke test. Show fewer alternatives when appropriate. |
| 3. Weather and risk recommendation engine | Batch UTC forecasts at checkpoint locations, normalize units and availability, implement threshold, load, interval mileage and ranking rules | Coverage, boundary and ranking tests including all-unsafe routes |
| 4. Frontend development | Implement accessible trip controls, alternative summaries, MapLibre routes and ETA checkpoint indicators. Add query/cache and UI libraries only where useful. | Keyboard and responsive layouts with clear status and route availability |
| 5. Weather heatmap and performance | Sample the trip corridor, implement fixed-time layer and 0–48 h control, tune budgets and rendering | Measured payload, provider request count, frame response and honest coverage display |
| 6. Comprehensive functional testing | Add RESPX scenarios, frontend integration, Playwright journeys and accessibility checks | Repeatable offline suite plus bounded live smoke tests where authorized |
| 7. Security audit and code review | Review threat model, validate real rate limits and cache isolation, run applicable security scans and fix findings | Bandit, pip-audit, npm audit, Semgrep, Gitleaks, authorized ZAP baseline and image scan if using containers |
| 8. Deployment and final delivery | Confirm terms and budgets, configure Vercel or existing EC2, smoke test, publish reviewed repository and record Loom | GitHub and hosted app links, verified 5–10 minute walkthrough |

## Phase 2 result

Function-based endpoints resolve US locations and generate distinct truck routes with normalized geometry, provider-timed checkpoints and critical restriction metadata. The implementation is verified offline with synthetic HERE responses. Production calls are gated by the provider access flag, configured quotas and a shared TLS quota store. Provider terms and account-specific limits remain listed in [API validation](docs/api-validation.md).

## Phase 3 result

The route analysis endpoint matches Open-Meteo forecasts to checkpoint ETAs, classifies and summarizes weather risk, and ranks eligible alternatives. Tests cover thresholds, expired forecasts, uncertain ETA windows, coverage, ranking and the complete mocked pipeline. The normalized hourly series is ready to reuse for the Phase 5 corridor.

## Phase 4 result

Routecast provides trip controls, a MapLibre map, ETA-based checkpoint and risk details, and backend-generated route comparisons. The frontend uses checkpoint geometry references for risk-coloured segments and resolves the departure time in the origin's time zone.

The Phase 4 gate verified trip input, keyboard address selection, route and checkpoint comparison, a WebGL map, five responsive layouts, WCAG A/AA checks, and the production build with deterministic fixtures. Live HERE remains disabled pending account metering.

## Phase 5 result

The map shows wind, rain and snow in the union of route corridors with an accessible 49-position timeline. Sampling preserves the checkpoint forecast budget. Slider changes reuse the existing response and preserve the trip recommendation and ETA risk. The [API contract and performance evidence](docs/architecture.md#corridor-and-performance) cover the fixture-based gate and sampling limits.

## Phase 6 result

Chrome and Django verified the original product requirements with deterministic short and long routes. The audit fixed expired advice, time zone drift on edited trips, incomplete upstream response handling and definite No Travel interval mileage. The production build passed touch, keyboard, reflow and network-recovery checks. The [performance measurements](docs/architecture.md#corridor-and-performance) distinguish browser frame scheduling from raster work.

## Phase 7 result

Production response headers and cross-origin request checks protect the browser workspace and metered API. HERE reserves the configured transaction weights across second, minute, day and calendar-month budgets and shares a rate-limit cooldown. Production-equivalent loopback requests and a local TLS Redis concurrency test verified the controls. The final run passed 247 offline backend tests, one separate TLS Redis test, 29 frontend tests and 12 browser tests. Critical frontend coverage reached 96.92% statements and 90.31% branches. Backend view coverage was 95.46%. Hosting and live account checks remain in Phase 8. [Security findings](docs/security/threat-model.md#phase-7-verification)

## Phase 8 release status

The public GitHub repository and Vercel workspace are available. Signed-out Chrome verified the live basemap on desktop and mobile. The same-origin Django API passed health and security checks, and the forecast adapter independently returned real 49-hour data. Production trip requests remain gated until the durable TLS Redis integration and the HERE account's usage and overage controls are verified. The final live trip smoke test and narrated Loom remain open. [Provider verification](docs/api-validation.md#phase-8-release-verification) · [Walkthrough](docs/walkthrough.md)
