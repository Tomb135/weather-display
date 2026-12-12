# Project notes for Claude

## Working with the owner
- Retired pilot, so technical aviation weather is welcome. Old C++ / Visual Basic background, rusty.
- Claude writes most or all of the code, but explains where things live and the ideas behind them.
- **Don't write app code until the owner explicitly says go and the approach is agreed.** Keep it interactive.
- Units: US and aviation (°F, mph or kt, inHg).

## Goal
A WeatherBug-style display with no ads, for a PC, a laptop, a phone, and an Oukitel Android tablet (with GPS) dedicated to weather in the RV. The RV has a SIM router, Starlink (Gen3 standard dish, not used in motion), and plenty of power (4500 W solar, 4 × 460 Ah at 12 V). Internet is always available except while driving.

## Agreed so far
- **Form:** a browser web app (PWA) installable to the home screen. HTTPS is required for GPS location.
- **Hosting:** GitHub Pages from this repository (public). Each machine keeps a local clone at `C:\Projects\WeatherDisplay`. GitHub is the sync hub; Google Drive is not used for code.
- **Data:** NWS API (api.weather.gov, free, no key) for forecasts, observations, and alerts. Aviation Weather Center data API for METAR/TAF etc. Check that the AWC API allows CORS; if it doesn't, use a small relay (Pi or Cloudflare Worker).
- **Modes:** a switch between Aviation and Recreational (e.g. a precipitation map).
- **First aviation feature:** nearest METAR/TAF.
- **Charts:** a must.
- **Saved locations:** the owner can type in and save locations, **synced across devices**. Storage method still to be decided, and the locations must not end up in this public repository.
- **Tablet:** runs inside Fully Kiosk Browser (Plus license OK) for camera motion wake and screen off after a few idle minutes.
- **Home Raspberry Pi:** always on, runs ADS-B. Optional later use as a relay, cache, or sync store. A second home Pi runs a LiveATC feed.
- **RV Raspberry Pi 4:** ADS-B only, used while traveling. Has a GPS dongle (could feed an "RV position" to devices without GPS, like the laptop). The RV router may also have GPS. Candidate uses: live traffic on the sectional, FIS-B weather (978 MHz) as a no-internet backup, offline cache. Tailscale was suggested to link all the Pis and devices.
- **Home Tempest weather station (must have):** a single Home page of its data, plus comparison with the current location and other saved locations. The Tempest API token is a secret: it must never go in this repository or browser code; it belongs in a backend.

## Built so far
- **Milestone 1 (2026-12-08):** plain HTML/CSS/JavaScript ES modules, no build step (file map in README.md). Run locally with `npm start` → http://localhost:8080 (Node.js LTS installed on the laptop). Location search (Open-Meteo geocoding, NWS station IDs like KPHX, "lat, lon"), save / delete with undo, GPS "My location" that reloads after moving ~2 mi, current conditions, 5-day forecast, mph/kt toggle. Times are shown in the location's own time zone.
- Saved locations are in browser localStorage for now; `public/js/locations.js` is the only file to change when sync arrives.
- Current conditions (Recreational): checks the 6 nearest NWS stations and uses the nearest one reported within 2 hours with temperature, dew point and wind. Only that station's values are shown; ones it doesn't report are left out. Labeled with ID, name, state (from the station's county zone code), rough type from the ID pattern (Airport / Volunteer station / Local station), distance and direction from the location ("16 mi to the W"), elevation difference vs. the NWS grid square, and age. One owner-approved exception: the NWS forecast sky cover for this hour sits in the observation card, labeled "NWS forecast for this spot".
- NWS only lists stations inside the forecast office's own area, so nearby airports across an office line are missed (e.g. St. George KSGU for Mesquite, NV). Fix later by adding METAR airports from aviationweather.gov through the relay.
- Search accepts "Town ST", "Town, ST" and "Town, State".
- **Top-bar shortcuts (2026-12-08):** 🏠 "Durango Tempest" and 📍 "Current Location" (icons only on narrow screens). Never put the real home address/coordinates or the Tempest station name (a street) in this repo.
- **Home Tempest (2026-12-08):** station ID and token live only in `.tempest.json` (git-ignored, server returns 403 for it). `tools/tempest.mjs` reads the Tempest REST API (cached 60 s); `tools/serve.mjs` serves `/api/tempest` with readings only (no token, no station name). `js/tempest.js` maps it to the NWS observation shape; Home refreshes every 2 min, shows Rain today, Pressure + trend, Lightning (strikes in last 3 h), UV (daytime), Feels like (if 3°F+ different). If Tempest fails, Home falls back to NWS for Durango and the header says why. Hosted version will need the Worker/Pi to hold the token. `node tools/check-tempest.mjs` tests the token without printing it.
- **RV position (2026-12-08):** the GL-X3000 router runs gpsd on port 2947 (set up per `docs/spitz-gps-setup.md`; community method, may need redoing after firmware updates). `tools/rv-position.mjs` reads gpsd (router 192.168.8.1 first, then the Pi at .50; override with `GPSD_HOSTS`), and `tools/serve.mjs` serves it at `/api/position`. `js/gps.js` picks: accurate device location → RV GPS → rough device guess → last known (localStorage, 7 days). The laptop's Windows location is off, so it relies on the RV GPS. `/api/position` only exists with the local server; the hosted (Cloudflare) version gets it from the router pushing to the Worker. The Pi doesn't run gpsd on the network yet.
- Owner usually camps in remote spots, often 15–30 mi and thousands of feet from the nearest station. That's fine by them: a quality reading from the nearest town is the goal (they can see the campsite weather outside).

## Observation decisions (2026-12-08)
- **Aviation mode:** METARs only, from aviationweather.gov (through the relay). Never mixed or estimated.
- **Recreational mode:** the big number is the **nearest real measurement**, labeled with station ID, type (Airport / RAWS / Local), distance, elevation difference and age. A terrain-adjusted model estimate for the exact spot may be shown smaller and labeled as an estimate.
- **No borrowing:** don't fill one station's missing values from another station. Show "—" instead.
- **Station choice rule (2026-12-08, agreed A+B+C):** candidates = nearest 8 NWS stations + AWC METAR airports within ~80 mi (via local server `/api/metars`, `tools/metar.mjs`; catches cross-office airports like KSGU for Mesquite). Pick the nearest with temp, dew point and wind, reported within **4 h**, and within **~2,000 ft** of the grid elevation. Over 2 h old shows the "Old report" badge. Fallbacks: drop the elevation check → any temp within 4 h → newest. Why: CEMP stations (CMP*) often go 2–3 h late; the old 2 h cutoff jumped to remote mountain stations (Wamp Springs, Colorado City) 15–20°F colder. Mesquite Airport (67L) has no sensors of its own.
- **Online version (2026-12-11, agreed):** Cloudflare Worker with static assets (not Pages: Pages' Git setup is now "legacy" and its Access switch covers only previews). `wrangler.jsonc` publishes `public/` (index.html, css, js, 404.html) with `not_found_handling: "404-page"`; auto-deploys from GitHub main via Workers Builds. Login gate DECIDED 2026-12-11: NOT Cloudflare Access (its Zero Trust signup wants card details even on Free; owner declined). Instead our own passphrase lock in the Worker: the app and its code stay public (repo is public anyway) and show NWS only; private data (/api/tempest, RV position, synced places) needs a device unlocked once with a passphrase (Cloudflare secret, entered by the owner), which sets a signed HttpOnly Secure cookie (~1 year); slow down wrong guesses; changing the passphrase locks out all devices. Tailscale and secret links considered and skipped. Free workers.dev address for now; custom domain maybe later. Later steps: Worker script for /api/tempest (token as a Cloudflare secret), /api/metars, RV position pushed from the Spitz router to the Worker with a private key. Only `public/` is ever published or served locally; keep server code, notes and secrets outside it. The owner does account creation, payment details and secrets themself.
- **Station rule additions (2026-12-11):** (1) a fresh report (under 2 h) at most ~10 mi farther beats an old (2-4 h) one at the same check level. (2) If aviationweather.gov is unavailable (`js/metar.js` returns null; on 2026-12-11 it answered the local server HTTP 403), `getAirportsViaNws` in `js/nws.js` finds airports within ~80 mi through NWS: point lookups ~60 mi away in 8 directions, one station list per forecast office, nearest 6 airports. Lists are cached per visit. Don't spoof a browser User-Agent to get past AWC. Also seen: CEMP stations sometimes send on-time reports with temp/dew/wind empty (likely MADIS quality control), which the rule correctly skips.
- **Synoptic Data API:** not worth paying for. Don't use.
- NWS observations: often 5-minute ASOS data with an empty `rawMessage` and ~40 min lag, so the raw METAR and its tenths-of-a-degree remarks are often missing. Real METARs will come from aviationweather.gov through the relay.

## Open (raise these with the owner)
- Tempest data route: Cloudflare Worker (recommended) vs. the Pi listening to the hub's local UDP broadcast.
- Repository visibility: owner said hold off on making it private. If it goes private, host on Cloudflare Pages instead of GitHub Pages.
- Where synced saved locations are stored (probably the same Worker).
- aviationweather.gov does **not** allow browser requests (no CORS header, tested 2026-12-01), so AWC calls must go through the relay (Worker). Its METAR JSON includes `fltCat`.
- Aviation map: VFR sectional base map (the FAA ArcGIS `VFR_Sectional` tile service works and allows browser requests; plan a Pi fallback), nearest airports with METAR/TAF, flight-category dots. Dot colors DECIDED (2026-12-01): standard AWC (VFR green, MVFR blue, IFR red, LIFR magenta).
- Screen layouts (home, forecast, map, aviation, locations, Tempest Home) and the Aviation/Recreational switch.
- Chart library; radar/precipitation map source.
- Home PC: install Git + GitHub CLI, sign in, clone the repository.
- Share the home Tempest data with weather networks that give free API access in return (owner is all for it). Check the current terms of Weather Underground, PWSweather/Xweather, CWOP and Windy.
