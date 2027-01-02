// Everything that talks to the National Weather Service API (api.weather.gov).
//
// How NWS works, in three steps:
//   1. /points/{lat},{lon}  → which forecast office and grid square covers the spot,
//                             plus links to its forecast, grid data and nearby stations.
//   2. Those links          → the 7-day forecast (12-hour periods) and raw grid data.
//   3. /stations/{id}/observations/latest → the most recent report (METAR) from a station.
//
// NWS is free and needs no key. It does ask scripts to identify themselves with a
// User-Agent header, but browsers don't allow web pages to set that header;
// NWS accepts browser requests without it.

import { distanceKm, bearingDeg, mToFt } from './units.js';
import { applyMetarDetail, describeMetar, getMetarObservations } from './metar.js';

const API = 'https://api.weather.gov';

/** An error with a message that's safe to show on screen. */
export class NwsError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fetch JSON from NWS, retrying once on network hiccups or server errors (NWS has occasional 500s). */
export async function getJson(url, retries = 1) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: { Accept: 'application/geo+json' } });
    } catch {
      if (attempt < retries) { await sleep(1500); continue; }
      throw new NwsError('Can’t reach the National Weather Service. Check the internet connection.');
    }
    if (res.ok) return res.json();
    if (res.status >= 500 && attempt < retries) { await sleep(1500); continue; }
    let detail = '';
    try {
      const body = await res.json();
      detail = body.detail || body.title || '';
    } catch { /* body wasn't JSON */ }
    throw new NwsError(detail || `The weather service answered with error ${res.status}.`, res.status);
  }
}

// ---------- Step 1: the point lookup ----------

const pointCache = new Map();

/** NWS wants at most 4 decimal places, without trailing zeros. */
const coord = (n) => String(Number(n.toFixed(4)));

export async function getPoint(lat, lon) {
  const key = `${coord(lat)},${coord(lon)}`;
  if (pointCache.has(key)) return pointCache.get(key);

  let json;
  try {
    json = await getJson(`${API}/points/${key}`);
  } catch (err) {
    if (err.status === 404) {
      throw new NwsError('The National Weather Service has no data for this spot. It covers the US and its territories only.', 404);
    }
    throw err;
  }
  const p = json.properties;
  const rel = p.relativeLocation?.properties;
  const point = {
    forecastUrl: p.forecast,
    gridUrl: p.forecastGridData,
    stationsUrl: p.observationStations,
    timeZone: p.timeZone,
    office: p.cwa,
    city: rel?.city ?? null,
    state: rel?.state ?? null,
  };
  pointCache.set(key, point);
  return point;
}

// ---------- Step 3: stations and observations ----------

/** Look up one station by ID (e.g. "KPHX"). Used by place search for airport codes. */
export async function getStation(id) {
  const json = await getJson(`${API}/stations/${encodeURIComponent(id.toUpperCase())}`, 0);
  const [lon, lat] = json.geometry.coordinates;
  return {
    id: json.properties.stationIdentifier,
    name: tidyName(json.properties.name),
    state: stateOf(json.properties),
    lat,
    lon,
  };
}

const stationListCache = new Map(); // stations don't move, so each list is fetched once per visit

/** Observation stations from an NWS station list, closest to (lat, lon) first. */
async function getNearbyStations(stationsUrl, lat, lon, limit = 15) {
  if (!stationListCache.has(stationsUrl)) stationListCache.set(stationsUrl, getJson(stationsUrl));
  let json;
  try {
    json = await stationListCache.get(stationsUrl);
  } catch (err) {
    stationListCache.delete(stationsUrl); // don't keep a failure
    throw err;
  }
  return json.features
    .slice(0, limit)
    .map((f) => {
      const [sLon, sLat] = f.geometry.coordinates;
      const id = f.properties.stationIdentifier;
      return {
        id,
        name: tidyName(f.properties.name),
        state: stateOf(f.properties),
        type: stationType(id),
        lat: sLat,
        lon: sLon,
        elevationM: val(f.properties.elevation),
        distKm: distanceKm({ lat, lon }, { lat: sLat, lon: sLon }),
        bearingDeg: bearingDeg({ lat, lon }, { lat: sLat, lon: sLon }), // direction from the location to the station
      };
    })
    .sort((a, b) => a.distKm - b.distKm);
}

/**
 * NWS doesn't give a station's state directly, but its county and forecast zone codes
 * start with it: ".../zones/county/NVC003" → "NV".
 */
function stateOf(props) {
  const zone = props.county || props.forecast || '';
  const m = zone.match(/\/([A-Z]{2})[CZ]\d{3}$/);
  return m ? m[1] : '';
}

/** Some networks send names in capitals ("WAMP SPRINGS"); show them as "Wamp Springs". */
function tidyName(name = '') {
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * A rough station type, guessed from the ID pattern (NWS doesn't say which network a station is in):
 *   KPHX, PHNL  → airport (ICAO code)
 *   A1303       → volunteer (CWOP citizen network)
 *   anything else (CMP27, BTTC1, NV045...) → local station (fire-weather, road, research, utility...)
 */
function stationType(id) {
  if (/^[KP][A-Z0-9]{3}$/.test(id)) return 'Airport';
  if (/^[A-G]\d{4}$/.test(id)) return 'Volunteer station';
  return 'Local station';
}

const val = (q) => (q && typeof q.value === 'number' ? q.value : null);

/** Latest observation from one station, converted to a simple object. Values stay metric. */
async function getLatestObservation(station) {
  const json = await getJson(`${API}/stations/${station.id}/observations/latest`, 0);
  const p = json.properties;
  const obs = {
    station,
    time: new Date(p.timestamp),
    text: p.textDescription || '',
    icon: p.icon || null,
    raw: p.rawMessage || '',
    tempC: val(p.temperature),
    dewC: val(p.dewpoint),
    precise: false,
    windDir: val(p.windDirection),
    windKmh: val(p.windSpeed),
    gustKmh: val(p.windGust),
    humidity: val(p.relativeHumidity),
    // Present weather in METAR code ("-SN", "+TSRA", "BR") and rain/melted-snow total for the last hour.
    // Airports report these; most town stations don't.
    presentWx: (p.presentWeather || []).map((w) => w.rawString).filter(Boolean),
    precip1hMm: val(p.precipitationLastHour),
    visibilityM: val(p.visibility),
    // NWS "barometricPressure" is the altimeter setting, in pascals.
    altimeterPa: val(p.barometricPressure),
    altimeterInHg: null,
    clouds: (p.cloudLayers || []).map((l) => ({
      amount: l.amount,
      baseFt: val(l.base) == null ? null : mToFt(val(l.base)),
    })),
  };
  applyMetarDetail(obs);
  return obs;
}

// Many non-airport stations report hourly, and NWS adds ~30-40 min of delay,
// so a good station's latest report is often 60-100 minutes old.
const STALE_MINUTES = 120; // older than this gets the "Old report" badge
const LATE_LIMIT_MINUTES = 240; // a close station may run this late before we look farther away
const ELEVATION_LIMIT_M = 610; // ~2,000 ft: skip stations this much higher or lower, if possible
const STATIONS_TO_CHECK = 8;
const FRESH_DETOUR_KM = 16; // ~10 mi: how much farther a fresh report may be to beat an old one
const AIRPORT_RANGE_KM = 129; // ~80 mi, same reach as the aviationweather.gov search
const AIRPORTS_TO_CHECK = 6;

/**
 * Airports within ~80 mi of a spot according to NWS, nearest first.
 * NWS only lists stations from one forecast office per spot, so we also ask about spots ~60 mi
 * away in 8 directions; any that fall in a different office bring that office's airports
 * (that's how St. George, UT shows up for Mesquite, NV). Point lookups and station lists are
 * cached, so this costs a few requests once per visit.
 */
export async function listAirportsNear(point, lat, lon) {
  const R = 96; // km, ~60 mi
  const offsets = [[0, 0], ...[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
    const r = (deg * Math.PI) / 180;
    return [(R * Math.cos(r)) / 111, (R * Math.sin(r)) / (111 * Math.cos((lat * Math.PI) / 180))];
  })];
  const points = await Promise.allSettled(offsets.map(([dLat, dLon]) =>
    dLat === 0 && dLon === 0 ? Promise.resolve(point) : getPoint(lat + dLat, lon + dLon)));
  // One station list per forecast office is enough: we sort by distance from OUR spot anyway.
  const byOffice = new Map();
  for (const r of points) if (r.status === 'fulfilled' && !byOffice.has(r.value.office)) byOffice.set(r.value.office, r.value.stationsUrl);
  const lists = await Promise.allSettled([...byOffice.values()].map((url) => getNearbyStations(url, lat, lon, Infinity)));
  const seen = new Set();
  return lists
    .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .filter((s) => s.type === 'Airport' && s.distKm <= AIRPORT_RANGE_KM && !seen.has(s.id) && seen.add(s.id))
    .sort((a, b) => a.distKm - b.distKm);
}

/** Backup for when aviationweather.gov can't be reached: airport reports through NWS. */
async function getAirportsViaNws(point, lat, lon, skip) {
  const airports = (await listAirportsNear(point, lat, lon)).filter((s) => !skip.has(s.id)).slice(0, AIRPORTS_TO_CHECK);
  const results = await Promise.allSettled(airports.map(getLatestObservation));
  return results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

/** Relative humidity from temperature and dew point (Magnus formula), for stations that omit it. */
function humidityFrom(tC, dC) {
  const f = (t) => Math.exp((17.625 * t) / (243.04 + t));
  return 100 * (f(dC) / f(tC));
}

/**
 * Current conditions for a spot: the nearest station that passes a quality check.
 *
 *   1. Gather candidates: the nearest 8 NWS stations, plus airport METARs within ~80 mi from
 *      the Aviation Weather Center (catches airports across forecast-office lines, like KSGU).
 *      If that feed is unavailable, the same airports come from NWS (getAirportsViaNws).
 *   2. Quality check: temperature, dew point AND wind, reported within 4 hours, and within
 *      ~2,000 ft of the spot's elevation (a mountain station is a poor stand-in for a valley).
 *   3. Use the nearest one that passes. A close station that's 2-4 hours late still wins over a
 *      fresh one far away; it gets the "Old report" badge. But a fresh report (under 2 h) that's
 *      at most ~10 mi farther beats an old one. Everything shown comes from that one station.
 *   4. If none pass, relax the elevation check, then accept any temperature within 4 hours,
 *      then the newest report of any kind.
 */
export async function getCurrentConditions(point, lat, lon) {
  const [stations, metars, elevationM] = await Promise.all([
    getNearbyStations(point.stationsUrl, lat, lon),
    getMetarObservations(lat, lon),
    getGridElevation(point.gridUrl),
  ]);
  const results = await Promise.allSettled(stations.slice(0, STATIONS_TO_CHECK).map(getLatestObservation));
  // NWS can run behind, and sometimes drops the gusts or clouds from a METAR. So when the same
  // airport's METAR is at least as new as the NWS report, and nothing basic is missing, use it.
  const metarOf = (o) => metars?.find((m) => m.station.id === o.station.id && m.raw);
  const hasBasics = (o) => o.tempC != null && o.dewC != null && o.windKmh != null;
  const nws = results.filter((r) => r.status === 'fulfilled').map(({ value: o }) => {
    const metar = metarOf(o);
    // Keep the NWS station details (its name for the airport), take everything else from the METAR.
    return metar && metar.time >= o.time && hasBasics(metar) ? { ...metar, station: o.station } : o;
  });
  const known = new Set(nws.map((o) => o.station.id));
  // aviationweather.gov unavailable (null)? Find the airports through NWS instead.
  const airports = metars ?? (await getAirportsViaNws(point, lat, lon, known).catch(() => []));
  const reports = [...nws, ...airports.filter((o) => !known.has(o.station.id))]
    .sort((a, b) => a.station.distKm - b.station.distKm);
  if (!reports.length) throw new NwsError('No nearby weather station has reported recently.');

  const age = (o) => (Date.now() - o.time.getTime()) / 60000;
  const inTime = (o) => age(o) <= LATE_LIMIT_MINUTES && o.tempC != null;
  const complete = (o) => inTime(o) && hasBasics(o);
  const similarHeight = (o) =>
    elevationM == null || o.station.elevationM == null || Math.abs(o.station.elevationM - elevationM) <= ELEVATION_LIMIT_M;
  // Strictest test first; the first test any report passes is the one we use.
  const tests = [(o) => complete(o) && similarHeight(o), complete, inTime];
  const test = tests.find((t) => reports.some(t));
  let pick = test ? reports.find(test) : reports.reduce((a, b) => (b.time > a.time ? b : a));
  // Nearest one is over 2 h old? Take a fresh report instead if it's at most ~10 mi farther.
  if (test && age(pick) > STALE_MINUTES) {
    const fresh = reports.find((o) => test(o) && age(o) <= STALE_MINUTES && o.station.distKm <= pick.station.distKm + FRESH_DETOUR_KM);
    if (fresh) pick = fresh;
  }

  const obs = { ...pick, stale: age(pick) > STALE_MINUTES };
  // NWS often passes on 5-minute airport readings without the original text. If the same airport's
  // METAR is at hand, show its text, with its own time (the numbers are from the newer reading).
  if (!obs.raw) {
    const metar = metarOf(obs);
    if (metar) Object.assign(obs, { raw: metar.raw, rawTime: metar.time });
  }
  if (obs.source === 'awc') Object.assign(obs, describeMetar(obs, point.timeZone));
  if (obs.humidity == null && obs.tempC != null && obs.dewC != null) obs.humidity = humidityFrom(obs.tempC, obs.dewC);
  return obs;
}

// ---------- Step 2: forecast and grid data ----------

/** The NWS 7-day forecast as a list of 12-hour periods ("Tonight", "Wednesday", ...). */
export async function getForecast(forecastUrl) {
  const json = await getJson(forecastUrl);
  const p = json.properties;
  return {
    issued: new Date(p.updateTime || p.updated || p.generatedAt),
    periods: p.periods.map((x) => ({
      name: x.name,
      start: new Date(x.startTime),
      isDay: x.isDaytime,
      tempF: x.temperatureUnit === 'C' ? Math.round((x.temperature * 9) / 5 + 32) : x.temperature,
      pop: x.probabilityOfPrecipitation?.value ?? null,
      wind: [x.windDirection, x.windSpeed].filter(Boolean).join(' '),
      icon: x.icon,
      short: x.shortForecast,
      detail: x.detailedForecast,
    })),
  };
}

/**
 * Pair 12-hour periods into days: { label, start, day, night }.
 * If the forecast starts at night ("Tonight"), that comes first with no daytime half.
 * Returns that partial night plus `count` full days.
 */
export function groupDays(periods, count = 5) {
  const days = [];
  let i = 0;
  if (periods[0] && !periods[0].isDay) {
    days.push({ label: periods[0].name, start: periods[0].start, day: null, night: periods[0] });
    i = 1;
  }
  const limit = count + days.length;
  for (; i < periods.length && days.length < limit; i += 2) {
    const day = periods[i];
    const night = periods[i + 1] && !periods[i + 1].isDay ? periods[i + 1] : null;
    days.push({ label: day.name, start: day.start, day, night });
    if (!night) i -= 1; // keep pairing in step if a night period is missing
  }
  return days;
}

/** "PT2H" / "P1DT6H" → milliseconds. */
function durationMs(iso) {
  const m = iso.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
  if (!m) return 0;
  const [, d = 0, h = 0, min = 0] = m.map((x) => Number(x) || 0);
  return ((d * 24 + h) * 60 + min) * 60000;
}

/** Value from an NWS grid time series ("validTime": "start/duration") that covers time `t`. */
function valueAt(series, t) {
  for (const v of series?.values || []) {
    const [startIso, dur] = v.validTime.split('/');
    const start = new Date(startIso).getTime();
    if (t >= start && t < start + durationMs(dur)) return v.value;
  }
  return null;
}

/**
 * The raw forecast grid holds hour-by-hour numbers (sky cover, wind, rain chance...).
 * For now we only need the forecast sky cover for the current hour, plus the grid square's
 * elevation (used to say how much higher or lower the weather station is). Charts will use more.
 */
// The grid is a big download and both the station check and the sky-cover box need it,
// so keep each one for 15 minutes.
const gridCache = new Map();
function getGrid(gridUrl) {
  const hit = gridCache.get(gridUrl);
  if (hit && Date.now() - hit.at < 15 * 60 * 1000) return hit.promise;
  const promise = getJson(gridUrl);
  gridCache.set(gridUrl, { promise, at: Date.now() });
  promise.catch(() => gridCache.delete(gridUrl));
  return promise;
}

/** The grid square's elevation in meters, or null if unavailable (the elevation check is then skipped). */
async function getGridElevation(gridUrl) {
  try {
    return val((await getGrid(gridUrl)).properties.elevation);
  } catch {
    return null;
  }
}

export async function getGridNow(gridUrl) {
  const json = await getGrid(gridUrl);
  const now = Date.now();
  return {
    skyCoverPct: valueAt(json.properties.skyCover, now),
    elevationM: val(json.properties.elevation),
  };
}
