// Airport reports (METARs) from the Aviation Weather Center, fetched through our local server
// (/api/metars), turned into the same observation shape the NWS code uses.
//
// These fill a gap: NWS lists only stations from one forecast office, so a spot near an office
// boundary can miss its best airport (Mesquite, NV misses St. George, UT).
// Without the local server (e.g. the future hosted version) this returns null and nws.js
// finds the airports through NWS instead.

import { distanceKm, bearingDeg } from './units.js';
import { sunTimes } from './sun.js';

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

// METAR present-weather codes → plain words. Only the precipitation kinds matter here;
// fog, mist, haze, smoke and dust are in OBSCURED below.
const PRECIP = { RA: 'rain', SN: 'snow', DZ: 'drizzle', PL: 'ice pellets', GR: 'hail', GS: 'small hail', SG: 'snow grains', IC: 'ice crystals', UP: 'precipitation' };

/** "-SN" → "Light snow", "+TSRA" → "Heavy thunderstorm, rain", "VCSH" → "Showers nearby". Null if no precipitation. */
export function decodePrecip(code) {
  const m = code.match(/^([-+]|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:RA|SN|DZ|PL|GR|GS|SG|IC|UP)*)$/);
  if (!m || (!m[3] && m[2] !== 'SH' && m[2] !== 'TS')) return null;
  const kinds = (m[3].match(/../g) || []).map((k) => PRECIP[k]);
  let text = kinds.join(' and ');
  if (m[2] === 'SH') text = text ? `${text} showers` : 'showers';
  if (m[2] === 'TS') text = text ? `thunderstorm, ${text}` : 'thunderstorm';
  if (m[2] === 'FZ') text = `freezing ${text}`;
  if (m[1] === '-') text = `light ${text}`;
  if (m[1] === '+') text = `heavy ${text}`;
  if (m[1] === 'VC') text = `${text} nearby`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Weather that makes it hard to see: METAR code → words and NWS picture name.
const OBSCURED = { FG: ['Fog', 'fog'], BR: ['Mist', 'fog'], HZ: ['Haze', 'haze'], FU: ['Smoke', 'smoke'], DU: ['Dust', 'dust'], SA: ['Blowing sand', 'dust'], DS: ['Dust storm', 'dust'], SS: ['Sandstorm', 'dust'] };
const SKY_PICTURE = { SKC: 'skc', CLR: 'skc', CAVOK: 'skc', FEW: 'few', SCT: 'sct', BKN: 'bkn', OVC: 'ovc', OVX: 'fog', VV: 'fog' };

/** The NWS picture name for one weather code, or null. Weather "in the vicinity" (VC) isn't here, so it gets none. */
function precipPicture(code) {
  if (code.startsWith('VC') || !decodePrecip(code)) return null;
  if (code.includes('TS')) return 'tsra';
  if (code.includes('FZ')) return 'fzra';
  const snow = /SN|SG|IC/.test(code);
  const rain = /RA|DZ|UP/.test(code);
  const ice = /PL|GR|GS/.test(code);
  if (snow) return rain ? 'rain_snow' : ice ? 'snow_sleet' : 'snow';
  if (ice) return rain ? 'rain_sleet' : 'sleet';
  return code.includes('SH') ? 'rain_showers' : 'rain';
}

/**
 * The words and picture under the temperature. NWS sends these with its own reports; a METAR from
 * the Aviation Weather Center has neither, so we work them out: precipitation first, then fog,
 * haze and the like, then the clouds.
 */
export function describeMetar(obs, timeZone) {
  const falling = obs.presentWx.filter((c) => !c.startsWith('VC') && decodePrecip(c));
  const murk = obs.presentWx.filter((c) => !c.startsWith('VC')).map((c) => OBSCURED[c.slice(-2)]).find(Boolean);
  const cloudiest = obs.clouds.reduce((most, c) => ((COVER_RANK[c.amount] ?? -1) > (COVER_RANK[most] ?? -1) ? c.amount : most), null);
  const text = falling.length ? falling.map(decodePrecip).join(', ') : murk?.[0] || obs.text;
  const picture = falling.length ? precipPicture(falling[0]) : murk?.[1] || SKY_PICTURE[cloudiest];
  const sun = sunTimes(obs.station.lat, obs.station.lon, timeZone, obs.time);
  const dayOrNight = sun && (obs.time < sun.rise || obs.time > sun.set) ? 'night' : 'day';
  return { text, icon: picture ? `https://api.weather.gov/icons/land/${dayOrNight}/${picture}?size=medium` : null };
}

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
      // A clear sky comes with no layers at all, only a one-word summary such as "CLR".
      if (!clouds.length && m.cover in COVER_RANK) clouds.push({ amount: m.cover, baseFt: null });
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
