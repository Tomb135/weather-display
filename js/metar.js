// Airport reports (METARs) from the Aviation Weather Center, fetched through our local server
// (/api/metars), turned into the same observation shape the NWS code uses.
//
// These fill a gap: NWS lists only stations from one forecast office, so a spot near an office
// boundary can miss its best airport (Mesquite, NV misses St. George, UT).
// Without the local server (e.g. the future hosted version) this returns null and nws.js
// finds the airports through NWS instead.

import { distanceKm, bearingDeg } from './units.js';

/**
 * Extra precision hidden in a METAR's remarks:
 *   "T01390039" = temperature +13.9 °C, dew point +3.9 °C (a leading 1 means below zero)
 *   "A3022"     = altimeter 30.22 inHg
 *   "P0012"     = 0.12 in of precipitation in the last hour
 */
export function applyMetarDetail(obs) {
  if (!obs.raw) return;
  const t = obs.raw.match(/\sT([01])(\d{3})(?:([01])(\d{3}))?(?=\s|$)/);
  if (t) {
    obs.tempC = ((t[1] === '1' ? -1 : 1) * Number(t[2])) / 10;
    if (t[3]) obs.dewC = ((t[3] === '1' ? -1 : 1) * Number(t[4])) / 10;
    obs.precise = true;
  }
  const a = obs.raw.match(/\sA(\d{4})(?=\s|$)/);
  if (a) obs.altimeterInHg = Number(a[1]) / 100;
  const p = obs.raw.match(/\sP(\d{4})(?=\s|$)/);
  if (p && obs.precip1hMm == null) obs.precip1hMm = (Number(p[1]) / 100) * 25.4;
}

const COVER_RANK = { SKC: 0, CLR: 0, CAVOK: 0, FEW: 1, SCT: 2, BKN: 3, OVC: 4, OVX: 5, VV: 5 };
const SKY = { SKC: 'Clear', CLR: 'Clear', CAVOK: 'Clear', FEW: 'Mostly clear', SCT: 'Partly cloudy', BKN: 'Mostly cloudy', OVC: 'Overcast', OVX: 'Sky obscured' };

/** "Saint George Muni, UT, US" → { name: "Saint George Muni", state: "UT" } */
function splitName(full = '') {
  const parts = full.split(',').map((s) => s.trim());
  if (parts.length >= 3 && parts.at(-1) === 'US') return { name: parts.slice(0, -2).join(', '), state: parts.at(-2) };
  return { name: full, state: '' };
}

/**
 * Airport reports within ~80 mi of a spot, nearest first.
 * Returns null when the feed isn't available (no local server, or aviationweather.gov refused),
 * so the caller can look for airports another way. An empty list means "none in range".
 */
export async function getMetarObservations(lat, lon) {
  let list;
  try {
    const res = await fetch(`/api/metars?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`, { cache: 'no-store' });
    if (!res.ok) return null;
    list = await res.json();
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;

  const here = { lat, lon };
  return list
    .filter((m) => m.icaoId && Number.isFinite(m.lat) && Number.isFinite(m.lon) && m.obsTime)
    .map((m) => {
      const where = { lat: m.lat, lon: m.lon };
      const { name, state } = splitName(m.name);
      const clouds = (m.clouds || []).map((c) => ({ amount: c.cover, baseFt: Number.isFinite(c.base) ? c.base : null }));
      // The sky description comes from the cloudiest layer.
      const top = clouds.reduce((most, c) => ((COVER_RANK[c.amount] ?? 0) > (COVER_RANK[most?.amount] ?? -1) ? c : most), null);
      const obs = {
        station: {
          id: m.icaoId,
          name,
          state,
          type: 'Airport',
          lat: m.lat,
          lon: m.lon,
          elevationM: Number.isFinite(m.elev) ? m.elev : null,
          distKm: distanceKm(here, where),
          bearingDeg: bearingDeg(here, where),
        },
        time: new Date(m.obsTime * 1000),
        text: top ? SKY[top.amount] || '' : '',
        icon: null,
        raw: m.rawOb || '',
        tempC: Number.isFinite(m.temp) ? m.temp : null,
        dewC: Number.isFinite(m.dewp) ? m.dewp : null,
        precise: false,
        windDir: Number.isFinite(m.wdir) ? m.wdir : null, // "VRB" (variable) becomes null
        windKmh: Number.isFinite(m.wspd) ? m.wspd * 1.852 : null,
        gustKmh: Number.isFinite(m.wgst) ? m.wgst * 1.852 : null,
        humidity: null,
        presentWx: m.wxString ? m.wxString.split(/\s+/) : [],
        precip1hMm: null,
        visibilityM: m.visib === '10+' ? 16093 : Number.isFinite(Number(m.visib)) ? Number(m.visib) * 1609.34 : null,
        altimeterPa: Number.isFinite(m.altim) ? m.altim * 100 : null,
        altimeterInHg: null,
        clouds,
        source: 'awc',
      };
      applyMetarDetail(obs);
      return obs;
    })
    .sort((a, b) => a.station.distKm - b.station.distKm);
}
