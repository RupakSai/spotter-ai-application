# Phase 1 API validation

Live probes ran locally on December 12, 2026, with existing keys and public US landmarks or city coordinates. The app did not call providers as part of its health check. No accounts, subscriptions or hosted infrastructure were provisioned. Keep raw provider payloads and local proof files out of Git.

## HERE Geocoding and Search

| Probe | Observed result |
| --- | --- |
| Address geocoding | HTTP 200 for 1600 Pennsylvania Avenue NW in Washington, DC. Result type was houseNumber, with a road-access coordinate. The position was about 5 m from an approximate public landmark coordinate, which is a sanity check, not a survey. |
| Autocomplete and lookup | Partial address returned a matching suggestion. The suggestion lacked a position, and Lookup by its ID returned position and access coordinates with HTTP 200. |
| Input failure | Nonsense query returned HTTP 200 with zero matches. Omitting the required query returned HTTP 400. |
| Access | Existing key authenticated against the geocode, autocomplete, lookup and routing endpoints. Account plan, entitlements and actual billing were not visible from these responses. |

[Geocoding and Search](https://docs.here.com/geocoding-and-search/docs)

## HERE Routing v8

| Live truck route | Returned routes | Approximate distance and duration by returned order |
| --- | --- | --- |
| Richmond, VA → Baltimore, MD | 3 | 154.4 mi / 160 min, 157.5 mi / 163 min, 156.6 mi / 166 min |
| Columbus, OH → Cincinnati, OH | 3 | 106.7 mi / 101 min, 126.2 mi / 119 min, 113.9 mi / 113 min |
| Boston waypoint / 4.10 m truck | 1 requested and returned | 2.9 mi / 11 min, two sections. No restriction notice in this sample. |
| New Jersey → Manhattan / 4.90 m truck | 1 requested and returned | HTTP 200 with critical violatedBlockedRoad and violatedVehicleRestriction notices and an info-level violatedAdminWideVehicleRestriction notice. |

Requested two alternatives for each interstate trip. The six decoded, single-section polylines had 1,132–2,681 vertices and 30–107 spans per section. Span offsets were valid and length/duration sums matched their travel summaries. HERE returned truck mode and echoed the exact departure instant with appropriate offsets. The first 25-mile checkpoints were about 26.4 and 24.4 minutes from departure using span time, versus 25.9 and 23.6 minutes using whole-route averages. This supports the more granular ETA method. No cargo load was supplied as truck weight. The probes did not demonstrate a shortfall after requesting two alternatives. The production adapter must accept returned counts below three and keep critical notices even on HTTP 200.

[Truck routing](https://docs.here.com/routing/docs/routing-v8-truck-routing) · [Route response and notices](https://docs.here.com/routing/reference/routing-api-v8-calculateroutes) · [Spans](https://docs.here.com/routing/docs/routing-v8-span) · [Time-dependent routing](https://docs.here.com/routing/docs/routing-v8-time-dependent-routing)

### HERE plan and fallback

HERE documents the retirement of the Limited Plan on August 31, 2025. Its historical request caps do not apply to the current Base Plan. HERE describes Base as monthly included thresholds by service with pay-as-you-go overage. The public pricing materials reviewed did not establish the current account-specific unit prices, request limits, metering for alternatives, or entitlement. Review the signed-in account's service quotas, credentials and terms before expanded usage. Phase 1 made 11 HERE HTTP calls (six search/geocoding/lookup and five routing). HTTP call count is not an invoice.

Base Plan terms exclude specified Asset Management and Optimization uses. The definition of Asset can include vehicles and people. Test-key access therefore does not establish permission to publish weather-based alternate truck-route rankings on a third-party map. Confirm the hiring-demo use, MapTiler co-display, permitted caching, attribution and quota/overage treatment with HERE or use a HERE agreement that expressly covers them. TomTom is the replacement candidate if HERE permission is unavailable. It documents truck routing, alternate routes and a 20,000 monthly included Routing API threshold on the public pricing page. Confirm its applicable license and geocoding, time-aware checkpoint detail, notices and basemap compatibility before any switch. TomTom was not live-tested or provisioned.

[HERE Base Plan pricing](https://www.here.com/get-started/pricing) · [Base Plan restrictions](https://www.here.com/get-started/pricing/base-plan-restrictions) · [Limited Plan retirement](https://knowledge.here.com/csm_kb?id=public_kb_csm_details&number=KB0028268) · [HERE Platform terms](https://legal.here.com/us-en/terms/here-platform-terms) · [TomTom route contract](https://docs.tomtom.com/routing-api/documentation/tomtom-maps/v1/calculate-route) · [TomTom pricing](https://docs.tomtom.com/pricing)

## Open-Meteo

- One request for five locations, including two real 25-mile checkpoint positions, returned 50 consecutive UTC rows per location. Hourly wind returned km/h, rain and showers mm, and snowfall cm. The data covered both checkpoint arrival-time brackets and the 0–48-hour horizon including the trailing accumulation lookup. A second batch for eight locations produced nonzero values for rain, showers and snowfall.
- The known equivalences 16.09344 km/h = 10 mph, 25.4 mm = 1 inch liquid, and 2.54 cm = 1 inch snow were checked with the conversion calculation. Wind is instantaneous at the timestamp. Rain and showers represent distinct preceding-hour accumulations to sum. Snowfall is the preceding hour's depth of new fallen snow. It differs from accumulated snow on the ground and liquid-water-equivalent precipitation. The architecture defines exact matching at and between hourly timestamps.
- No nulls occurred in the initial 50-hour batch. An out-of-horizon request returned HTTP 400. Null and partial coverage behavior remains a Phase 3 offline test case. Default forecast documentation lists seven days and supports requesting up to 16, subject to model, variable and returned time coverage.
- Open-access limits list 600 calls/minute, 5,000/hour, 10,000/day and a published 300,000/month. IP/application limits can apply earlier behind shared serverless egress. Pricing weights calls by selected variables, duration, models and locations. Budget conservatively at one unit per location for the proposed four-variable, short, one-model-equivalent requests. The successful 5- and 8-location batches budget 13 units, plus one reserved for the invalid probe. At the proposed 300-site ceiling, 20 uncached analyses can cost up to 6,000 units. The live probes had no billing counter. Verify metering for automatic model selection and enforce quotas on weighted work.
- Free service terms permit non-commercial use and identify the free tier for evaluation and prototyping. The private local hiring prototype fits that stated purpose as scoped here. A hosted hiring demo has no explicit published carve-out. Obtain provider confirmation for the actual audience/use or use the commercial endpoint under an approved plan. A self-hosted Open-Meteo instance under its applicable open-source/data licenses is a fallback if the operational cost is acceptable. A U.S. NWS adapter is also a possible no-license-fee fallback, but its precipitation intervals and snowfall coverage need validation before it can satisfy these requirements.
- Display Open-Meteo credit and a CC BY 4.0 link with the forecasts, identify conversions/derivations and follow applicable upstream model credits. Data licensing and hosted API access terms apply independently.

[Forecast API and units](https://open-meteo.com/en/docs) · [Terms](https://open-meteo.com/en/terms) · [Pricing and call calculator](https://open-meteo.com/en/pricing) · [Attribution](https://open-meteo.com/en/licence) · [NWS API](https://www.weather.gov/documentation/services-web-api) · [NWS precipitation intervals](https://www.weather.gov/gis/ndfd_metadata.html)

## MapTiler and MapLibre

The existing key returned HTTP 200 for the Streets v4 style under the local app origin (style version 8, two sources and 164 layers). The same style request with an unrelated origin returned HTTP 403. This confirms origin enforcement for the two tested origins.

Local headless Chrome loaded the style, reached MapLibre's idle state with basemap tiles loaded, and verified HTTP 200 and a non-empty body for a tile fetched from the map. Rendered-feature queries found the real HERE route line and checkpoint markers. The wind-weighted heatmap layer used five Open-Meteo values along that geometry. Linked MapTiler and OpenStreetMap text and the linked MapTiler logo were present, and no MapLibre errors fired. The proof explicitly set the MapLibre worker URL through Vite. This established layer feasibility. Corridor coverage, quantitative intensity and slider performance are Phase 5 checks.

MapTiler requires linked text attribution for its data and OpenStreetMap where used, and a linked MapTiler logo on Free. Configure the exact deployed domains in MapTiler, keep localhost out of the hosted key's allowed origins, and use a separate development key when the plan permits. MapTiler lists Free for testing, prototypes, personal or non-commercial use, 100,000 API requests per month, 5,000 SDK map sessions per month and one API key. Browser MapLibre use with direct MapTiler tiles counts tile requests. Account usage and hosted-demo permission were not verified. The build exposes only the dedicated browser key when it is referenced.

[Origin restrictions](https://docs.maptiler.com/guides/developer/credentials/api-key/) · [Attribution](https://docs.maptiler.com/guides/map-design/attribution/add-attribution/) · [Pricing](https://www.maptiler.com/cloud/pricing/) · [MapLibre examples](https://maplibre.org/maplibre-gl-js/docs/examples/)

## Phase 2 licensing and verification status

Phase 2 rechecked official plan and pricing guidance. The public HERE materials establish the Base Plan restrictions and the retirement of the Limited Plan. The public pages do not establish this app ID's contract or quotas. Before enabling live HERE traffic, confirm in the account or with HERE that this app ID covers local hiring-assessment validation and the intended hosted truck-weather route comparison, including displaying geometry on MapTiler and retaining or caching provider results if needed. Confirm the app's per-service burst and sustained limits, included monthly transactions, overage rates, and how alternate routes are metered. Set the aggregate application ceilings below those limits. No live HERE requests ran in Phase 2. All automated provider tests used synthetic responses.

The hosted decision still needs confirmation that the intended audience and use qualify under Open-Meteo's endpoint terms, the MapTiler plan and Vercel Hobby terms, or a plan or fallback covering that use. Protect provider budgets at ingress as well as with shared application quotas. Vercel's Hobby WAF documents one fixed-window rate rule per project. It cannot meter downstream provider work by itself.

[HERE pricing](https://www.here.com/get-started/pricing) · [Base Plan restrictions](https://www.here.com/get-started/pricing/base-plan-restrictions) · [Open-Meteo terms](https://open-meteo.com/en/terms) · [MapTiler Cloud pricing](https://www.maptiler.com/cloud/pricing/) · [Vercel WAF limits](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)

## Phase 3 weather verification

One local Open-Meteo request for a public US coordinate confirmed the shape of the two requested UTC rows, zero UTC offset, identity encoding, and the hourly units km/h, mm, mm, and cm for wind, rain, showers, and snowfall. The automated suite uses mocked providers. No live HERE requests ran in Phase 3. The account-specific HERE quota and hosted licensing gates still apply.

[Open-Meteo forecast period and units](https://open-meteo.com/en/docs) · [Open-Meteo quotas and call weights](https://open-meteo.com/en/pricing)

## Phase 4 HERE permission update

On December 12, 2026, the project owner confirmed that HERE permits the intended assessment use case. Permission is settled for that scope. Additional live calls remain disabled until the account's burst and sustained limits, monthly allowance, overage policy, and alternative-route metering are verified. Public documentation and the existing data-plane key do not establish those account-specific values. A Chrome smoke test ran the production React build against Django with offline HERE and Open-Meteo fixtures. It verified suggestions, origin time zone, CSRF, route analysis and 49 forecast frames. A separate visual check used the live MapTiler basemap.

## Phases 6 and 7 account gate

An administrator needs to open the HERE organization’s Billing & Usage or Usage Manager, select the subscription and the app ID associated with the existing key, and provide the current burst and sustained service quotas, monthly allowance and remaining units, and the overage rate and hard-cap behaviour. Confirm the billable unit count for one truck routing request requesting a primary route and two alternatives. An alert alone does not stop overage charges. A redacted summary is sufficient. The public documentation and data-plane key cannot establish these details. Phase 6 and 7 verification used offline provider fixtures. [HERE Cost Management](https://docs.here.com/usage/docs/get-started)

## Phase 8 release verification

- The authenticated HERE dashboard showed an active Base Plan subscription and app usage of five Truck Routing, two Geocoding and three Autocomplete transactions. Usage can lag by two days. Published Base Plan pricing showed up to 5,000 included monthly Truck Routing transactions and 30,000 each for Geocoding and Autocomplete. HERE documents one Truck Routing transaction per request, consistent with the five historical routing probes, including requests for alternatives. The dashboard did not show an account-specific remaining balance, burst and sustained limits, or a hard spend cap. The public calculator describes its prices as indicative. The hosted HERE flag remains off. [HERE Base Plan pricing](https://www.here.com/get-started/pricing)
- The MapTiler account showed Free and a dedicated key. The localhost allowlist spelling was corrected. The personal assessment uses the plan's prototype and non-commercial scope. The final production hostname belongs on the same exact allowlist alongside localhost and the loopback IP. [MapTiler Free plan](https://www.maptiler.com/cloud/pricing/)
- Open-Meteo publishes non-commercial limits of fewer than 600 calls per minute, 5,000 per hour and 10,000 per day, with site-based weighting for multi-location requests and potentially tighter limits on shared egress. Routecast includes CC BY 4.0 attribution. The hosted weather flag remains off while the live routing and quota-store gates are pending. No fixture forecasts are served as live data. [Terms](https://open-meteo.com/en/terms) · [Pricing and weighting](https://open-meteo.com/en/pricing) · [Attribution](https://open-meteo.com/en/licence)
- Vercel Hobby hosts the personal evaluation workspace and same-origin Django API. No paid plan was selected. The permanent Upstash Free integration requires acceptance of Marketplace terms. An isolated free 72-hour database verified authenticated TLS, counter expiry and four admissions from 24 concurrent three-unit reservations against a 12-unit limit. The temporary database is not the hosted quota store. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Upstash Free](https://upstash.com/pricing/redis)

## Phase 8 release verification

The authenticated HERE account showed one active Base Plan subscription. The app's usage view showed five Truck Routing, two Geocode/Reverse Geocode and three Autocomplete transactions. Its usage can lag by up to two days. The public Base Plan calculator lists 5,000 monthly truck-routing transactions and 30,000 each for geocoding and autocomplete in the indicative free bands. Its truck-rate detail specifies one transaction per request, consistent with the five historical truck requests, including two requesting alternatives. The first indicative truck overage is €2.33 per 1,000. Exact account burst, sustained ceilings, current remaining included usage and a hard overage stop were not visible in the account. The published rates describe the Base Plan, with the account agreement controlling actual rates. No additional HERE calls were made. [HERE Base Plan pricing](https://www.here.com/get-started/pricing)

The dedicated MapTiler key is on the Free plan. Its allowlist previously had a misspelled localhost entry. The published Free plan covers noncommercial prototypes, includes 100,000 API requests per month, and requires MapTiler and source attribution. The Vercel deployment is for a personal, noncommercial assessment. [MapTiler pricing](https://www.maptiler.com/cloud/pricing/) · [Vercel Hobby terms](https://vercel.com/legal/terms)

Open-Meteo publishes noncommercial limits of 600 calls per minute, 5,000 per hour and 10,000 per day, with limits potentially reached sooner on shared hosting IPs. The app reserves quota per forecast site and uses a 7-day UTC horizon. Forecast data requires attribution. The existing free forecast endpoint remains the configured provider for the noncommercial assessment. Hosted forecast requests were kept disabled while full trip verification was gated. [Open-Meteo terms](https://open-meteo.com/en/terms) · [Pricing and request weights](https://open-meteo.com/en/pricing) · [Attribution](https://open-meteo.com/en/licence)

Upstash Free publishes a hard 500,000-command monthly limit. A dedicated temporary database verified authenticated TLS, atomic weighted admissions and TTL expiry. It expires after 72 hours and is outside the production configuration. Vercel's permanent Free Upstash installation stopped at Marketplace terms acceptance. Both production provider flags remain off until durable Redis and the account-specific HERE ceilings are confirmed. No paid subscription or plan upgrade was requested. [Upstash Free](https://upstash.com/pricing/redis) · [Temporary Redis lifecycle](https://upstash.com/docs/agent-resources/cli)
