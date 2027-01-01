# Weather Display

An ad-free weather dashboard that follows your GPS location, built as a web app (PWA) so it runs on a PC, laptop, phone, or a dedicated Android tablet in an RV.

- **Recreational mode**: current conditions, hourly and 7-day forecasts, charts, precipitation map, and alerts from the [National Weather Service API](https://www.weather.gov/documentation/services-web-api).
- **Aviation mode**: nearest METAR/TAF and more from the [Aviation Weather Center](https://aviationweather.gov/data/api/).

## Status

Milestone 1 works: location search, save and delete; current conditions (temperature, dew point, wind, clouds and more); 5-day forecast.

## Run it on your computer

Needs [Node.js](https://nodejs.org/) (LTS). In a terminal, from this folder:

```
npm start
```

Then open http://localhost:8080 in a browser. Press Ctrl+C in the terminal to stop.

## Where things live

| File | Job |
|---|---|
| `public/` | Everything the browser loads. Only this folder is published online |
| `public/index.html` | Page skeleton |
| `public/404.html` | "Not found" page (also stops Cloudflare answering unknown addresses with the main page) |
| `wrangler.jsonc` | Cloudflare settings: publishes `public/` plus the Worker as the online app |
| `worker/index.js` | The online server (Cloudflare Worker): passphrase lock, Tempest and airport relays |
| `shared/tempest.js`, `shared/metar.js` | Tempest and airport-report fetching, used by both the Worker and the local server |
| `public/js/lock.js` | "This device" box in the menu: unlock/lock (online only) |
| `public/css/style.css` | Looks (follows the device's light/dark mode) |
| `public/js/app.js` | The conductor: what's on screen, when to refresh, button wiring |
| `public/js/nws.js` | All calls to api.weather.gov |
| `public/js/geocode.js` | Place search (Open-Meteo, NWS station IDs, coordinates) |
| `public/js/lastseen.js` | Remembers the last weather, so the app shows something the moment it opens |
| `public/js/locations.js` | Saved locations: kept on each device, shared between unlocked devices |
| `shared/places.js` | Rules for combining the shared list of saved locations |
| `tools/online.mjs` | Lets the local version share saved locations through the online version |
| `public/js/gps.js` | "My location" from the device |
| `public/js/render.js` | Draws data on the page |
| `public/js/alerts.js` | Gets and sorts the NWS warnings, watches and advisories |
| `public/js/alerts-view.js` | The warnings banner and the window with the full text |
| `public/js/warning-outlines.js` | Outlines of urgent warnings on the map |
| `public/js/alert-area.js` | "Show area on map": shades where one alert applies |
| `public/js/pollen.js`, `shared/pollen.js`, `tools/pollen.mjs` | One-line juniper pollen forecast (Atmospore, through the server) |
| `public/js/map.js` | Map screen: one slider from the past hour of NWS radar into the forecast |
| `public/js/forecast.js` | Which forecast hours there are, and when to fetch them |
| `public/js/hrrr.js` | Gets the HRRR forecast pictures (Iowa State University) and turns them into numbers |
| `public/js/forecast-layer.js` | Draws the forecast smoothly on the graphics chip |
| `public/vendor/maplibre/` | MapLibre, the free map-drawing library (version 6.23.1, copied in unchanged; BSD license) |
| `public/js/units.js` | Unit conversions and formatting |
| `tools/serve.mjs` | Tiny local web server for testing; also answers `/api/position` |
| `public/js/sun.js` | Calculates sunrise and sunset from coordinates and date |
| `tools/metar.mjs` / `public/js/metar.js` | Airport METARs from aviationweather.gov via the local server (fills NWS office-boundary gaps; if it's unavailable, `public/js/nws.js` finds the airports through NWS) |
| `tools/tempest.mjs` | Local server's Tempest reader, using the private `.tempest.json` (never committed) |
| `public/js/taf.js` | Airport forecast (TAF): the station's own, or the nearest airport that has one |
| `public/js/tempest.js` | Shows the home Tempest readings via the local server |
| `tools/rv-position.mjs` | Reads the RV's position from gpsd on the router or Pi (see `docs/spitz-gps-setup.md`) |

## Where "My location" comes from

Best first: the device's own accurate location (phone/tablet GPS) → the RV's GPS via the local
server (`/api/position`, router first, Pi as backup) → the device's rough guess (laptops) →
the last good position this device remembers. The header says which one is in use.
