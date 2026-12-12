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

- **HERE** · The authenticated dashboard showed one active Base Plan subscription and reported five truck-routing, two geocoding and three autocomplete transactions for the app. Usage can lag by two days. The published calculator shows indicative monthly included bands of 5,000 truck-routing transactions and 30,000 each for geocoding and autocomplete. It specifies one truck-routing transaction per request, consistent with five historical requests, including two requesting alternatives. Its first indicative truck overage is €2.33 per 1,000 transactions. The agreement controls actual pricing. The dashboard did not expose the current remaining included balance, account-specific burst and sustained limits or a hard overage stop. No new HERE request ran. The production flag remains off. [HERE Base Plan calculator](https://www.here.com/get-started/pricing)
- **MapTiler** · The existing dedicated key is on Free. Its misspelled localhost entry was corrected and the production hostname was added alongside localhost and loopback. Chrome loaded the live Streets v4 style, attribution logo, worker, sprites and vector tiles from that host. Free includes 100,000 tile API requests per month and requires attribution. The assessment is a personal noncommercial prototype. [MapTiler plan and attribution](https://www.maptiler.com/cloud/pricing/)
- **Open-Meteo** · An independent live batch through the Django adapter returned all 49 aligned UTC hours for two public sites in Richmond and Baltimore. It used one HTTP request for two location units and took 731 ms. This verified units and availability for the forecast adapter only. Free terms specify fewer than 600 calls per minute, 5,000 per hour and 10,000 per day, and shared IP limits can apply earlier. Site-based quotas remain in place. Hosted trip weather is disabled pending full release verification. [Open-Meteo terms](https://open-meteo.com/en/terms) · [Request weights](https://open-meteo.com/en/pricing) · [Attribution](https://open-meteo.com/en/licence)
- **Hosting and Redis** · Both Vercel Hobby projects are connected to the public GitHub repository. The permanent Free Upstash Marketplace installation stopped at terms acceptance. An isolated free 72-hour database verified authenticated TLS, TTL expiry and four admissions from 24 concurrent three-unit reservations against a 12-unit budget. That database is outside production. Free permits 500,000 commands per month and rejects excess commands. No paid plan or upgrade was selected. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Upstash Free](https://upstash.com/pricing/redis) · [Temporary Redis lifecycle](https://upstash.com/docs/agent-resources/cli)

## Live production release

The dedicated Upstash Free database is connected only to the production Django project, with eviction disabled. Vercel increments shared counters over authenticated TLS. Four of 24 concurrent three-unit reservations were admitted under a 12-unit test limit. Expiry and fail-closed behavior were verified. The Free plan includes 500,000 commands per month and can remove a database after prolonged inactivity. [Upstash Free](https://upstash.com/pricing/redis) · [Inactivity policy](https://upstash.com/docs/redis/help/faq#what-happens-if-my-database-is-not-used)

The owner approved bounded live usage under the active HERE Base Plan. The application reserves three units per truck request and caps HERE at 6/20/120/300 units per second/minute/day/month. Autocomplete uses at most 75% of the minute, day and month ceilings so address resolution and routing retain headroom. All windows are reserved together in Redis. Denied work leaves their counters unchanged, and admitted provider attempts remain charged to the application budget. Open-Meteo has 300/1,000/2,000 sites per minute/hour/day. HERE's exact account rates and provider-side spending controls remain unconfirmed. [HERE Base Plan pricing](https://www.here.com/get-started/pricing)

| Live trip | Checkpoints | Cargo | Routes | Analysis response |
| --- | --- | --- | --- | --- |
| Richmond, VA → Baltimore, MD | 25 mi | 35,000 lb | 3 | 1.55 s |
| Columbus, OH → Cincinnati, OH | 10 mi | 41,000 lb | 2 | 1.43 s |
| Richmond, VA → Charlotte, NC | 50 mi | 29,000 lb | 3 | 1.80 s |

All eight routes had full checkpoint forecast coverage and an eligible recommendation per trip. The signed-out browser verified the live basemap, checkpoint details and all 49 forecast positions, with no extra API calls during slider changes. The three analyses reserved 24 HERE units and 244 Open-Meteo sites in the app counters. A separate live forecast verified the ETA arithmetic and unit conversions against the same raw response. Wind in later provider fetches differed from some earlier trip values, while the checked precipitation periods and readings agreed.

## Interface redesign release

The map-first interface shipped to production from `f1348ce` through the Git-connected Vercel projects after owner approval. The backend code and provider quotas are unchanged. The previous release, `eb30b9a`, is tagged `routecast-production-eb30b9a` for rollback.

Production served the documented Content Security Policy and security headers, the self-hosted Geist font and a healthy API. A form post without a CSRF token was rejected with 403. One live trip, Denver, CO → Salt Lake City, UT at 25-mile checkpoints and 35,000 lb, returned two routes and an eligible recommendation in 1.96 s. Moving the timeline across 48 hours and switching layers made no API or forecast requests, and the console recorded no errors at 1440 × 900 or 390 × 844.
