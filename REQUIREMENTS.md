# Requirements traceability

The private assessment has two pages. This checklist paraphrases the source for a public repository. Phases and acceptance checks below are engineering decisions. A checked item means the acceptance check has been met, including any conditions named in the row.

## Mandatory product and delivery requirements

| Done | ID | Source | Client requirement | Acceptance evidence | Phase |
| --- | --- | --- | --- | --- | --- |
| [x] | R01 | p. 1 | React + Django web app for choosing a truck route using weather, cargo load and travel time | The production React build completed a real Django request flow using offline provider fixtures. The live provider gate is tracked separately. | 2–4 |
| [x] | R02 | p. 1 | Enter origin and destination | Accepted addresses resolve independently. Invalid and ambiguous locations get actionable feedback. | 2, 4 |
| [x] | R03 | p. 1 | Enter departure date and time | Display the selected zone and send an offset-aware departure. Check date and time boundaries. | 2, 4 |
| [x] | R04 | p. 1 | Enter load weight | Cargo weight in pounds drives risk overrides. Test the strict threshold values. | 3, 4 |
| [x] | R05 | p. 1 | Generate three route options using a routing API | Request a primary and two alternatives. Three real options on representative trips. Surface the actual count if fewer are returned. | 2 |
| [x] | R06 | p. 1 | Sample weather every 10, 25 or 50 miles using the estimated arrival time | Parameterized distance and ETA tests for all spacings plus a trailing partial interval | 2–3 |
| [x] | R07 | pp. 1–2 | Classify checkpoint weather with the wind, rain, snow and load rules | Boundary, override, mixed hazards, units and missing-value tests | 3 |
| [x] | R08 | pp. 1–2 | Recommend the best route using the exact priority order below | Isolate each tie-break and test both empty and ineligible route sets. | 3 |
| [x] | R09 | p. 1 | Map all routes, checkpoints, risks, ETAs and route summaries | Browser test for route visibility, selected route, checkpoints and summary consistency | 4 |
| [x] | R10 | p. 1 | Trip-corridor weather heatmap with a 0–48 hour slider | Verified with offline forecasts and Playwright for wind, rain and snow, missing data, keyboard endpoints, unchanged recommendations and no fetches on slider movement. | 5 |
| [x] | R11 | p. 2 | GitHub repository | Public main branch verified by unauthenticated clone and offline build. | 8 |
| [x] | R12 | p. 2 | Hosted application | Signed-out Chrome analyzed three real trips at 10, 25 and 50 miles. Live weather, truck alternatives and the 49-hour timeline were verified. | 8 |
| [ ] | R13 | p. 2 | 5–10 minute Loom walkthrough | Recording plan and timed narration are ready. The owner will record and share the narrated Loom. | 8 |

The client permits third-party routing, geocoding and weather services. Prioritize correctness and clarity over extra features. Evaluation weights are **40%** routing, weather, risk and recommendations, **40%** interface, map and heatmap performance, **15%** code quality, and **5%** documentation and walkthrough. Validate the main workflow first, then map/slider responsiveness, then review and delivery.

### Client risk table

| Condition | Low | Moderate | High | Severe | No Travel |
| --- | --- | --- | --- | --- | --- |
| Wind (mph) | <25 | 25–34 | 35–44 | 45–54 | ≥55 |
| Rain (in/hr) | <0.10 | 0.10–0.25 | 0.25–0.50 | 0.50–1.00 | >1.00 |
| Snowfall (in/hr) | <0.5 | 0.5–1.0 | 1.0–2.0 | 2.0–3.0 | >3.0 |

Wind at 55 mph or higher is No Travel at any load. At 45–54 mph, load **over** 30,000 lb makes it No Travel. At 35–44 mph, load **over** 40,000 lb makes it Severe. The exact ranking order is fewest Severe miles, then fewest High miles, then lowest average risk, then shortest travel time.

## Engineering acceptance checklist

- [x] Phase 1 foundation exposes a local health endpoint and reports its status in the browser.
- [x] Backend location search, geocoding and lookup cover selected, typed, ambiguous and absent US locations.
- [x] Backend validates departure offsets, spans and elapsed timing. Offline tests cover checkpoints at all three spacings, multiple sections, waits, daylight-saving changes and degraded timing.
- [x] Backend retains critical truck restrictions, returns actual distinct routes and bounds routing work. Phase 2 verification uses offline provider fixtures.
- [x] Preserve normalized road geometry, distances and provider timings. Cargo load stays distinct from actual truck parameters.
- [x] The API keeps routes with absent or expired forecasts and reports unknown segments and eligibility. The workspace displays both.
- [x] The backend applies and tests the threshold, segment and recommendation interpretations in [Architecture](docs/architecture.md).
- [x] Verify provider permissions, apply shared production quotas and test live trips on the public host. [Release verification](docs/api-validation.md#live-production-release)

- [x] Phase 4 verifies keyboard autocomplete, departure conversion at the origin, route and checkpoint selection, and five responsive layouts with deterministic data.
- [x] Phase 6 verifies the functional requirements against the running application and offline provider fixtures. The 10, 25 and 50-mile intervals also run through the API on a long trip. Browser checks cover touch, 320 px reflow, offline interruption, refresh, keyboard access and forecast updates.
