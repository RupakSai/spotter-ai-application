# Implementation roadmap

Each phase requires explicit authorization. Phase 1 stops at the local scaffold, technical decisions and validation report.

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

## Phase 2 scope

Implement the form-encoded request contract, address resolution and HERE Routing v8 adapter. Request time-aware truck routes with real alternatives and normalized notices. Validate and decode section and span geometry, reconcile totals, and place 10/25/50-mile checkpoints including endpoints. Keep weather and ranking gated for Phase 3. Test input validation, provider errors, count shortfalls, malformed geometry, span fallbacks, time offsets, restrictions and endpoint consistency. Confirm the account permits local development before expanding live validation.
