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
| `index.html` | Page skeleton |
| `css/style.css` | Looks (follows the device's light/dark mode) |
| `js/app.js` | The conductor: what's on screen, when to refresh, button wiring |
| `js/nws.js` | All calls to api.weather.gov |
| `js/geocode.js` | Place search (Open-Meteo, NWS station IDs, coordinates) |
| `js/locations.js` | Saved locations (browser storage for now) |
| `js/gps.js` | "My location" from the device |
| `js/render.js` | Draws data on the page |
| `js/units.js` | Unit conversions and formatting |
| `tools/serve.mjs` | Tiny local web server for testing; also answers `/api/position` |
| `js/sun.js` | Calculates sunrise and sunset from coordinates and date |
| `tools/metar.mjs` / `js/metar.js` | Airport METARs from aviationweather.gov via the local server (fills NWS office-boundary gaps; if it's unavailable, `js/nws.js` finds the airports through NWS) |
| `tools/tempest.mjs` | Reads the home Tempest station using the private `.tempest.json` (never committed) |
| `js/tempest.js` | Shows the home Tempest readings via the local server |
| `tools/rv-position.mjs` | Reads the RV's position from gpsd on the router or Pi (see `docs/spitz-gps-setup.md`) |

## Where "My location" comes from

Best first: the device's own accurate location (phone/tablet GPS) → the RV's GPS via the local
server (`/api/position`, router first, Pi as backup) → the device's rough guess (laptops) →
the last good position this device remembers. The header says which one is in use.
