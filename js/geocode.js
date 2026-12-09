// Place search: turns what you type into map coordinates.
//
// Accepts:
//   - a town or place name ("Quartzsite"), or a ZIP code ("85364")  → Open-Meteo geocoding
//   - an airport / weather station ID ("KPHX")                       → NWS station lookup
//   - raw coordinates ("33.66, -114.23")
//
// Open-Meteo is free for non-commercial use, needs no key, and asks for credit
// (see the page footer). Results are limited to the US because NWS only covers the US.

import { getStation } from './nws.js';

const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';

/** Returns a list of { name, detail, lat, lon, kind } (kind: "place" | "airport" | "station" | "coords"). */
export async function searchPlaces(query) {
  const q = query.trim();
  if (!q) return [];

  const ll = q.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (ll) {
    const lat = Number(ll[1]);
    const lon = Number(ll[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return [{ name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, detail: 'Coordinates', lat, lon, kind: 'coords' }];
    }
  }

  // Both lookups run at the same time; either may come back empty.
  const [station, places] = await Promise.all([
    /^[A-Za-z][A-Za-z0-9]{3}$/.test(q) ? getStation(q).catch(() => null) : Promise.resolve(null),
    searchOpenMeteo(q),
  ]);

  const results = [];
  if (station) {
    results.push({
      name: station.id,
      detail: station.state ? `${station.name}, ${station.state}` : station.name,
      lat: station.lat,
      lon: station.lon,
      kind: 'station',
    });
  }
  return results.concat(places);
}

const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};

/**
 * Split "Mesquite NV", "Mesquite, NV" or "Mesquite, Nevada" into the place name and state.
 * The geocoder searches names only, so we search "Mesquite" and keep the Nevada matches.
 */
function splitState(q) {
  const words = q.split(/[\s,]+/).filter(Boolean);
  // Try a two-word state name ("New Mexico") first, then one word ("NV", "Nevada").
  for (const n of [2, 1]) {
    if (words.length <= n) continue;
    const tail = words.slice(-n).join(' ').toLowerCase();
    const state =
      (n === 1 && tail.length === 2 ? STATES[tail.toUpperCase()] : null) ||
      Object.values(STATES).find((s) => s.toLowerCase() === tail);
    if (state) return { name: words.slice(0, -n).join(' '), state };
  }
  return { name: q, state: null };
}

async function searchOpenMeteo(query) {
  const { name, state } = splitState(query);
  if (!state) return geocode(query, 10);
  const inState = (await geocode(name, 30)).filter((r) => r.state === state);
  // Nothing in that state? The last word may be part of the name ("Fort Washington"): search it all.
  return inState.length ? inState.slice(0, 10) : geocode(query, 10);
}

async function geocode(q, count) {
  const url = `${GEOCODE}?name=${encodeURIComponent(q)}&count=${count}&language=en&format=json&countryCode=US`;
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('Place search is unreachable. Check the internet connection.');
  }
  if (!res.ok) throw new Error(`Place search failed (error ${res.status}).`);
  const json = await res.json();
  return (json.results || []).map((r) => ({
    name: r.name,
    detail: [r.admin2, r.admin1].filter(Boolean).join(', '),
    state: r.admin1 || '',
    lat: r.latitude,
    lon: r.longitude,
    kind: r.feature_code === 'AIRP' ? 'airport' : 'place',
  }));
}
