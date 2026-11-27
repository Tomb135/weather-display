# Project notes for Claude

## Working with the owner
- Retired pilot, so technical aviation weather is welcome. Old C++ / Visual Basic background, rusty.
- Claude writes most or all of the code, but explains where things live and the ideas behind them.
- **Don't write app code until the owner explicitly says go and the approach is agreed.** Keep it interactive.
- Units: US and aviation (°F, mph or kt, inHg).

## Goal
A WeatherBug-style display with no ads, for a PC, a laptop, a phone, and an Oukitel Android tablet (with GPS) dedicated to weather in the RV. The RV has a SIM router, Starlink, and plenty of power.

## Agreed so far
- **Form:** a browser web app (PWA) installable to the home screen. HTTPS is required for GPS location.
- **Hosting:** GitHub Pages from this repository (public). Each machine keeps a local clone at `C:\Projects\WeatherDisplay`. GitHub is the sync hub; Google Drive is not used for code.
- **Data:** NWS API (api.weather.gov, free, no key) for forecasts, observations, and alerts. Aviation Weather Center data API for METAR/TAF etc. Check that the AWC API allows CORS; if it doesn't, use a small relay (Pi or Cloudflare Worker).
- **Modes:** a switch between Aviation and Recreational (e.g. a precipitation map).
- **First aviation feature:** nearest METAR/TAF.
- **Charts:** a must.
- **Saved locations:** the owner can type in and save locations, **synced across devices**. Storage method still to be decided, and the locations must not end up in this public repository.
- **Tablet:** runs inside Fully Kiosk Browser (Plus license OK) for camera motion wake and screen off after a few idle minutes.
- **Home Raspberry Pi:** always on, runs ADS-B. Optional later use as a relay, cache, or sync store.

## Open
- Screen layouts (home, forecast, map, aviation, locations).
- Chart library, radar/precipitation map source, sync storage.
