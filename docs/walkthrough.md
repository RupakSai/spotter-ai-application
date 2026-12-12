# Routecast walkthrough

Aim for about 7 minutes 30 seconds. Record the workspace and one architecture tab. Mute notifications, close provider dashboards, and keep the address bar, inputs and map attribution visible. In Loom, select Screen Only or Screen and Camera, choose the browser window, test your microphone, and review the recording before sharing it.

## Prepare the demonstration

1. Check the [hosted workspace](https://routecast-weather-routing.vercel.app/) in a signed-out window before recording. Describe the actual route count and forecasts the app shows that day.
2. Use **Richmond, VA → Baltimore, MD**, a departure 30–60 minutes ahead in the origin's time zone, 35,000 lb and 25-mile checkpoints. The live smoke test returned three alternatives. The verified backup is **Richmond, VA → Charlotte, NC**, 29,000 lb and 50-mile checkpoints, which also returned three. Use Columbus, OH → Cincinnati, OH at 41,000 lb and 10 miles to demonstrate how the app handles a shortfall. That test returned two alternatives. Select the city suggestions and analyze once per run.
3. The verified offline fallback is Baltimore, MD → Pittsburgh, PA using clearly labeled browser fixtures. From `frontend/`, run `ROUTECAST_CAPTURE_DIR=/tmp/routecast-walkthrough npm run test:browser -- --headed --grep "captures the desktop"` to rehearse and capture it. The browser test feeds deterministic responses through the workspace. For narration with manual control, launch the same test with `--debug` and step through the actions in the Playwright inspector. Introduce this explicitly as fixture playback. Never describe those routes or forecasts as live.
4. Put Routecast and the repository README in separate tabs before recording. Review the [live release checks](api-validation.md#live-production-release) before describing the hosted configuration. Label any fixture fallback on screen.

## Suggested narration and actions

**0:00–0:40 · The problem**

“Hi, I’m Rupak. This is Routecast, a truck route comparison tool. A storm can affect two routes differently even when their origins and destinations are the same. The truck also reaches each part of the road at a different time. The tool compares the weather expected when the truck is there, and explains what drove the recommendation.”

**0:40–1:55 · Set up a trip**

Show the planner. Type the origin and destination, select each suggestion, and point to the departure time zone. Set the departure, cargo and checkpoint interval. Click **Compare routes** once.

“The origin establishes the time zone, so my browser’s local time zone doesn’t change the departure instant I send to the server. Checkpoints can be 10, 25 or 50 miles apart. Cargo weight is used by the weather rules. The truck routing service handles the road network and returns restriction notices.”

Pause while the analysis loads. Point to the recommended route card: drive time, distance, arrival and the server’s reason. Identify the actual number of alternatives in the comparison list.

**1:55–3:25 · Compare routes and inspect a checkpoint**

Select an alternative from the list or its map label, then open a stretch under **Weather to watch**, a checkpoint on the map, or one under **All checkpoints**. Step through checkpoints with the arrows in the checkpoint card. Point to the ETA and wind, rain and snowfall. If the checkpoint has an ETA range or unavailable data, show the corresponding label.

“The server uses the provider’s section and span times to estimate arrivals along the route. It matches wind to the arrival instant and rain and snow to the corresponding hourly period. The forecast and the departure both use UTC internally. I can inspect a checkpoint in its own local time zone.”

“Wind of 55 mph or higher triggers No Travel at any load. From 45 to below 55 mph the same applies above 30,000 pounds. From 35 to below 45 mph cargo above 40,000 pounds raises wind risk to Severe. These are strict cargo cutoffs. Rain and snowfall can also determine the final risk.”

Point to the recommendation explanation. “The server rules out routes that fail the eligibility checks. It then compares Severe miles, High miles, the distance-weighted average, and finally travel time. The UI presents that comparison and the reason returned by Django.”

**3:25–4:30 · Explore the forecast**

Select Rain, then Snow. Move the timeline to +24h and +48h, or press play. Point to the forecast time, the legend thresholds and the **Your trip** band on the timeline. Toggle the overlay and confirm the route recommendation stays put.

“The layer answers a different question. It shows conditions across the map at one selected instant. Route risk continues to use the truck’s individual checkpoint arrival times. The overlay is clipped to the trip corridor, with physical units and hatching for missing cells. Slider changes use the 49 frames already downloaded.”

**4:30–5:10 · Show mobile**

Use Chrome’s device toolbar. The planner and results sit in a bottom sheet over the map; drag or tap its handle to resize it. Select a checkpoint and move the timeline at the top. Show the risk labels and legend alongside the colours.

**5:10–6:20 · Explain the implementation**

Open the architecture link in the README. “React handles interaction and MapLibre renders the road and weather layers. Django validates requests, calls HERE and Open-Meteo through separate adapters, and computes eligibility and ranking. We keep route geometry once and reference it from checkpoints. Weather locations are deduplicated and batched. The map reuses a raster and clip path, so changing the forecast hour requires no upstream request.”

“Playwright also separates frame scheduling from raster writes. In the local fixture runs, the large outliers mainly came from waiting on the browser frame. The raster writes themselves were short.”

**6:20–7:05 · Tests and security**

Open the requirements checklist or the security notes. Mention the offline provider fixtures, threshold and time-zone cases, Playwright viewport checks, and TLS Redis concurrency test. Show only sanitized documentation. “The server owns HERE credentials and metering. The browser receives the restricted basemap key. Shared quota checks fail closed, requests and responses are bounded, and the weather display preserves unknown conditions.”

**7:05–7:35 · Close**

Return to the map. “Routecast brings route timing, forecast uncertainty and truck restrictions into one comparison. The useful part is being able to see both the route recommendation and the conditions behind it. Thanks for taking a look.”

## Likely interview questions

| Question | Short answer |
| --- | --- |
| Why not use average speed for checkpoint ETAs? | HERE provides timed sections and spans along the road. The adapter uses cumulative distance within those spans and flags section-level estimates with an uncertainty window. |
| Why exclude partial forecast coverage? | A missing measurement can hide severe conditions. Unknown miles cannot improve the ranking. An independently confirmed No Travel hazard still excludes the route. |
| Why does moving the slider leave the result unchanged? | The overlay shows one global forecast time. The ranking has already evaluated weather along each trip's ETA timeline. |
| Why interpolate a raster instead of adding heatmap points? | The values represent physical intensity. Normalized interpolation preserves those units and avoids raising intensity where routes overlap. |
| What happens if a provider or Redis fails? | Routing errors are sanitized. Missing forecasts stay unknown. Unavailable production quota storage prevents new provider requests. |
| How does the app handle DST and units? | It derives the origin time zone, rejects ambiguous local times, and converts hourly values to mph and inches before classifying them. |
| What would you improve for operational use? | Verify vehicle dimensions with the router, validate forecast quality against observations, add deployment monitoring and tune provider budgets using measured billing. |
