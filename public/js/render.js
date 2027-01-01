// Drawing: turns data into what you see on the page. No network calls happen here.
//
// Elements are built with the small h() helper instead of pasting HTML text,
// so a place name or forecast text from an API can never inject code into the page.

import {
  cToF, fmtTempF, fmtSpeed, compass, compass8, fmtInt, mToMiles, mmToIn, paToInHg, kmToMiles, distanceKm, bearingDeg,
} from './units.js';
import { sunTimes } from './sun.js';

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

const $ = (id) => document.getElementById(id);

// ---------- Time ----------

export function fmtAge(date) {
  const min = Math.round((Date.now() - date.getTime()) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hrs = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${hrs} h ${rest} min ago` : `${hrs} h ago`;
}

/** Zulu (UTC) time the way pilots write it: "0535Z". */
const zulu = (date) => `${date.toISOString().slice(11, 16).replace(':', '')}Z`;

/** Clock time in the location's own time zone, e.g. "7:45 PM MST". */
export function fmtTime(date, timeZone) {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'short' }).format(date);
}

// ---------- Header ----------

/** Where "My location" came from: "RV router GPS", "last known position, 3 h ago", "approx. ±12 mi"... */
function sourceLabel(gps) {
  if (!gps) return '';
  if (gps.source === 'rv') return gps.sourceName || 'RV GPS';
  if (gps.source === 'saved') return `last known position, ${fmtAge(gps.time)}`;
  // This device's own location. Laptops guess from Wi-Fi or internet address; say so when it's rough.
  if (gps.accuracyM > 1600) return `approx. ±${Math.round(kmToMiles(gps.accuracyM / 1000))} mi`;
  return 'device GPS';
}

export function renderHeader(place, gps) {
  $('placeName').textContent = place ? place.name : 'Weather';
  $('placeName').classList.toggle('saved', place?.kind === 'saved'); // the star comes from style.css
  let sub = '';
  if (place?.kind === 'gps') {
    sub = [place.near ? `Near ${place.near}` : 'Current location', sourceLabel(gps)].filter(Boolean).join(' · ');
  } else if (place) {
    sub = place.detail || (place.near ? `Near ${place.near}` : '');
    // For any other place: how far and which way it is from where you are now.
    if (gps) {
      const mi = Math.round(kmToMiles(distanceKm(gps, place)));
      const rough = gps.accuracyM > 5000 ? 'approx. ' : ''; // laptop guesses can be far off
      const fromYou = mi < 1 ? 'where you are' : `${rough}${fmtInt(mi)} mi ${compass8(bearingDeg(gps, place))} of you`;
      sub = [sub, fromYou].filter(Boolean).join(' · ');
    }
  }
  $('placeSub').textContent = sub;
  $('saveBtn').hidden = place?.kind !== 'search';
}

// ---------- Current conditions ----------

export function renderCurrentMessage(text, isError = false) {
  const el = $('current');
  el.classList.remove('has-data');
  el.replaceChildren(h('p', { class: isError ? 'error' : 'muted' }, text));
}

const COVER = { SKC: 'Clear', CLR: 'Clear', FEW: 'Few', SCT: 'Scattered', BKN: 'Broken', OVC: 'Overcast', VV: 'Obscured' };

function cloudsStat(layers) {
  if (!layers.length) return { value: '—' };
  if (layers.every((l) => l.amount === 'CLR' || l.amount === 'SKC')) {
    // CLR comes from automated stations: no clouds detected below 12,000 ft.
    return { value: 'Clear', sub: layers[0].amount === 'CLR' ? 'None below 12,000 ft' : '' };
  }
  const list = layers
    .filter((l) => l.baseFt != null)
    .map((l) => `${l.amount} ${fmtInt(Math.round(l.baseFt / 100) * 100)}`)
    .join(' · ');
  const ceiling = layers.find((l) => ['BKN', 'OVC', 'VV'].includes(l.amount) && l.baseFt != null);
  return {
    value: list || COVER[layers[0].amount] || layers[0].amount,
    sub: ceiling ? `Ceiling ${fmtInt(Math.round(ceiling.baseFt / 100) * 100)} ft` : 'No ceiling',
  };
}

function windStat(obs, unit) {
  // \u00A0 is a space that can't break: "ESE 108°" and "3 mph" each stay in one piece.
  const keep = (text) => text.replaceAll(' ', '\u00A0');
  if (obs.windKmh == null) return { value: '—' };
  if (Math.round(obs.windKmh) === 0) return { value: 'Calm' };
  const dir = obs.windDir == null ? 'Variable' : `${compass(obs.windDir)} ${String(Math.round(obs.windDir)).padStart(3, '0')}°`;
  return {
    value: `${keep(dir)} ${keep(fmtSpeed(obs.windKmh, unit))}`,
    sub: obs.gustKmh ? `Gusts ${fmtSpeed(obs.gustKmh, unit)}` : 'No gusts reported',
  };
}

// METAR present-weather codes → plain words. Only the precipitation kinds matter here;
// fog, mist and haze already show in the description under the temperature.
const PRECIP = { RA: 'rain', SN: 'snow', DZ: 'drizzle', PL: 'ice pellets', GR: 'hail', GS: 'small hail', SG: 'snow grains', IC: 'ice crystals', UP: 'precipitation' };

/** "-SN" → "Light snow", "+TSRA" → "Heavy thunderstorm, rain", "VCSH" → "Showers nearby". Null if no precipitation. */
function decodePrecip(code) {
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

/** The Precipitation box, or null when the station doesn't report precipitation at all. */
function precipStat(obs) {
  const inches = (mm) => (mm === 0 ? 'none' : mmToIn(mm) < 0.01 ? 'trace' : `${mmToIn(mm).toFixed(2)} in`);
  // Tempest's rain gauge: today's total, plus the last hour and yesterday.
  if (obs.precipTodayMm != null) {
    const subs = [];
    if (obs.precip1hMm) subs.push(`Last hour: ${inches(obs.precip1hMm)}`);
    if (obs.precipYesterdayMm != null) subs.push(`Yesterday: ${inches(obs.precipYesterdayMm)}`);
    const today = inches(obs.precipTodayMm);
    return stat('Rain today', today === 'none' ? 'None' : today[0].toUpperCase() + today.slice(1), subs.join(' · '));
  }
  const now = obs.presentWx.map(decodePrecip).filter(Boolean);
  const lastHour = obs.precip1hMm;
  const reports = now.length || lastHour != null || obs.station.type === 'Airport';
  if (!reports) return null;
  let sub = '';
  if (lastHour != null) {
    const inches = mmToIn(lastHour);
    sub = `Last hour: ${lastHour === 0 ? 'none' : inches < 0.01 ? 'trace' : `${inches.toFixed(2)} in`}`;
  }
  return stat('Precipitation', now.length ? now.join(', ') : 'None reported', sub);
}

function visibilityText(m) {
  if (m == null) return '—';
  const mi = mToMiles(m);
  if (mi >= 9.95) return '10+ mi';
  return `${mi >= 3 ? Math.round(mi) : mi.toFixed(1)} mi`;
}

/** "Feels like 18°F", shown under the temperature when it differs by 3°F or more (wind chill or heat). */
function feelsLike(obs, tempF) {
  if (obs.feelsLikeC == null || tempF == null) return '';
  const f = cToF(obs.feelsLikeC);
  return Math.abs(f - tempF) >= 3 ? `Feels like ${Math.round(f)}°F` : '';
}

/** Tempest's lightning detector. Shown only when there were strikes in the last 3 hours. */
function lightningStat(obs) {
  if (!obs.lightning3h && !(obs.lastStrikeTime && Date.now() - obs.lastStrikeTime < 3 * 3600 * 1000)) return null;
  const count = obs.lightning1h ? `${obs.lightning1h} strike${obs.lightning1h === 1 ? '' : 's'} last hour` : `${obs.lightning3h || 'Some'} in 3 hours`;
  const last = obs.lastStrikeKm != null && obs.lastStrikeTime
    ? `Last ${fmtAge(obs.lastStrikeTime)}, about ${Math.round(kmToMiles(obs.lastStrikeKm))} mi away`
    : '';
  return stat('⚡ Lightning', count, last);
}

function stat(label, value, sub) {
  return h('div', { class: 'stat' },
    h('div', { class: 'stat-label' }, label),
    h('div', { class: 'stat-value' }, value),
    sub ? h('div', { class: 'stat-sub' }, sub) : null);
}

/** "1,700 ft lower than you" / "about the same elevation" (station vs. the location's grid square). */
function elevationText(stationM, placeM, isGps, placeName) {
  if (stationM == null || placeM == null) return '';
  const diffFt = Math.round(((stationM - placeM) * 3.28084) / 100) * 100;
  if (Math.abs(diffFt) < 300) return 'about the same elevation';
  const who = isGps ? 'you' : placeName || 'this location';
  return `${fmtInt(Math.abs(diffFt))} ft ${diffFt < 0 ? 'lower' : 'higher'} than ${who}`;
}

/**
 * Everything shown here comes from ONE station (obs.station). Values that station
 * doesn't report are simply left out: town stations usually have no clouds, visibility
 * or altimeter; airports have them all. Exception: forecast sky cover, clearly labeled.
 */
/**
 * Where the station is. Always relative to you when we know where you are ("64 mi SW of you").
 * When viewing another place, also how far the station is from that place, but only if it's
 * more than ~2 miles away (otherwise it's effectively at that place).
 */
function stationWhere(s, place, gps) {
  const fmt = (km, deg, who) => {
    const mi = Math.round(kmToMiles(km));
    return mi < 1 ? `under 1 mi from ${who}` : `${fmtInt(mi)} mi ${compass8(deg)} of ${who}`;
  };
  const parts = [];
  if (gps) parts.push(fmt(distanceKm(gps, s), bearingDeg(gps, s), 'you'));
  // (Not for the home Tempest: "Durango Tempest" is the station itself, not a town to compare with.)
  if (place && place.kind !== 'gps' && s.id !== 'Tempest' && (!gps || kmToMiles(s.distKm) >= 2)) {
    parts.push(fmt(s.distKm, s.bearingDeg, place.name));
  }
  return parts;
}

/** Sunrise, sunset and day length for the place on screen, in that place's own time zone. */
function sunBlock(place, timeZone) {
  if (!place || !timeZone) return null;
  const sun = sunTimes(place.lat, place.lon, timeZone);
  if (!sun) return null;
  const time = (d) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(d);
  const zone = fmtTime(sun.rise, timeZone).split(' ').pop();
  const minutes = Math.round((sun.set - sun.rise) / 60000);
  return h('div', { class: 'sun' },
    h('div', { class: 'sun-row' }, h('span', { class: 'sun-label' }, 'Sunrise'), h('span', { class: 'sun-time' }, time(sun.rise))),
    h('div', { class: 'sun-row' }, h('span', { class: 'sun-label' }, 'Sunset'), h('span', { class: 'sun-time' }, time(sun.set))),
    h('div', { class: 'sun-note' }, `Daylight ${Math.floor(minutes / 60)} h ${minutes % 60} min · ${zone}`));
}

/** The TAF line: "TAF" for the station on screen, or "TAF · nearest: KEED Needles, 20 mi NW". */
function tafBlock(taf, timeZone, open) {
  const s = taf.station;
  const mi = Math.max(1, Math.round(kmToMiles(s.distKm)));
  const title = taf.own ? 'TAF' : `TAF · nearest: ${s.id} ${s.name.split(',')[0]}, ${mi} mi ${compass8(s.bearingDeg)}`;
  const until = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', timeZone, timeZoneName: 'short' }).format(taf.ends);
  return h('details', { class: 'metar raw-taf', open },
    h('summary', {}, `${title} · ${zulu(taf.issued)} (now ${zulu(new Date())})`),
    h('code', {}, taf.text),
    h('p', { class: 'taf-note' },
      `${taf.amended ? 'Amended' : 'Issued'} ${fmtTime(taf.issued, timeZone)} · valid until ${until} · times in the TAF are Zulu`));
}

export function renderCurrent(obs, grid, { taf, earlier, failed, windUnit, isGps, place, gps, timeZone }) {
  const s = obs.station;
  const tempF = obs.tempC != null ? cToF(obs.tempC) : null;
  const dewF = obs.dewC != null ? cToF(obs.dewC) : null;
  const spread = tempF != null && dewF != null
    ? `Spread ${Math.round(tempF - dewF)}°F (${(obs.tempC - obs.dewC).toFixed(obs.precise ? 1 : 0)} °C)`
    : '';
  const inHg = obs.altimeterInHg ?? (obs.altimeterPa != null ? paToInHg(obs.altimeterPa) : null);
  const details = [
    s.type,
    ...stationWhere(s, place, gps),
    elevationText(s.elevationM, grid?.elevationM, isGps, place?.name),
  ].filter(Boolean);
  // Each fact is its own .fact box, so a long line breaks between facts, never inside one.
  const facts = details.flatMap((text, i) => [
    h('span', { class: 'fact' }, i < details.length - 1 ? `${text} ·` : text), ' ']);

  const hero = h('div', {},
    // Just opened: this is the weather from last time, until the fresh data arrives.
    earlier ? h('p', { class: 'earlier' }, `Weather from ${fmtAge(earlier)} · ${failed ? 'can’t update right now' : 'updating…'}`) : null,
    h('div', { class: 'hero' },
      obs.icon ? h('img', { src: obs.icon, alt: '' }) : null,
      h('div', {},
        h('div', { class: 'hero-temp' }, tempF != null ? `${Math.round(tempF)}°F` : '—'),
        h('div', { class: 'hero-text' }, obs.text || feelsLike(obs, tempF))),
      sunBlock(place, timeZone)),
    h('div', { class: 'source station', title: s.name }, `${s.id} · ${s.name}${s.state ? `, ${s.state}` : ''}`),
    h('div', { class: 'source' }, ...facts),
    h('div', { class: 'source' }, `Observed ${fmtAge(obs.time)}`, obs.stale ? h('span', { class: 'badge' }, 'Old report') : null));

  const items = [];
  if (obs.dewC != null) items.push(stat('Dew point', fmtTempF(obs.dewC), spread));
  if (obs.humidity != null) items.push(stat('Humidity', `${Math.round(obs.humidity)}%`));
  if (obs.windKmh != null) {
    const wind = windStat(obs, windUnit);
    items.push(stat('Wind', wind.value, wind.sub));
  }
  const precip = precipStat(obs);
  if (precip) items.push(precip);
  if (obs.clouds.length) {
    const clouds = cloudsStat(obs.clouds);
    items.push(stat('Clouds', clouds.value, clouds.sub));
  }
  if (obs.visibilityM != null) items.push(stat('Visibility', visibilityText(obs.visibilityM)));
  const lightning = lightningStat(obs);
  if (lightning) items.push(lightning);
  if (obs.source === 'tempest') {
    if (inHg != null) {
      const trend = { rising: 'Rising ↗', falling: 'Falling ↘', steady: 'Steady →' }[obs.pressureTrend] || '';
      items.push(stat('Pressure', `${inHg.toFixed(2)} inHg`, [trend, 'sea level'].filter(Boolean).join(' · ')));
    }
    if (obs.uv != null && obs.solarWm2 > 0) items.push(stat('UV index', String(Math.round(obs.uv))));
  } else if (inHg != null) {
    items.push(stat('Altimeter', `${inHg.toFixed(2)} inHg`));
  }
  // The one exception to "only from the station": the owner wants sky cover here.
  // It's the NWS forecast for this spot and this hour, and it's labeled that way.
  if (grid?.skyCoverPct != null) items.push(stat('Sky cover', `${Math.round(grid.skyCoverPct)}%`, 'NWS forecast for this spot'));
  // The card is redrawn often (a phone's GPS sends a new position every second or so), so keep
  // Raw METAR and TAF open if they were open before; otherwise they snap shut right after a tap.
  const wasOpen = (name) => Boolean($('current').querySelector(name)?.open);
  if (obs.raw) items.push(h('details', { class: 'metar raw-metar', open: wasOpen('.raw-metar') }, h('summary', {}, `Raw METAR · ${zulu(obs.rawTime ?? obs.time)} (now ${zulu(new Date())})`), h('code', {}, obs.raw)));
  if (taf) items.push(tafBlock(taf, timeZone, wasOpen('.raw-taf')));

  const stats = h('div', { class: 'stats' }, items);

  const el = $('current');
  el.classList.add('has-data');
  el.replaceChildren(hero, stats);
}

// ---------- Forecast ----------

export function renderForecastMessage(text, isError = false) {
  $('forecast').replaceChildren(h('p', { class: isError ? 'error' : 'muted' }, text));
  $('dayDetail').hidden = true;
}

function dayLabel(d, timeZone) {
  if (!d.day || /^(Today|This Afternoon|Tonight|Overnight)$/i.test(d.label)) return d.label;
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'numeric', day: 'numeric', timeZone }).format(d.start);
}

export function renderForecast(days, timeZone, openIndex, onToggle) {
  const cards = days.map((d, i) => {
    const main = d.day || d.night;
    const pop = Math.max(d.day?.pop ?? 0, d.night?.pop ?? 0);
    return h('button', { class: 'day' + (i === openIndex ? ' open' : ''), type: 'button', 'aria-expanded': String(i === openIndex), onclick: () => onToggle(i) },
      h('div', { class: 'day-name' }, dayLabel(d, timeZone)),
      main.icon ? h('img', { class: 'day-icon', src: main.icon, alt: '' }) : null,
      h('div', { class: 'day-temps' },
        d.day ? h('span', { class: 'hi', title: 'High' }, `${d.day.tempF}°`) : null,
        d.night ? h('span', { class: 'lo', title: 'Low' }, `${d.night.tempF}°`) : null),
      h('div', { class: 'day-pop', title: 'Chance of precipitation' }, pop >= 10 ? `💧 ${pop}%` : ''),
      h('div', { class: 'day-short' }, main.short));
  });
  $('forecast').replaceChildren(...cards);

  const detail = $('dayDetail');
  const open = days[openIndex];
  if (!open) {
    detail.hidden = true;
    return;
  }
  detail.hidden = false;
  detail.replaceChildren(...[open.day, open.night].filter(Boolean).map((p) =>
    h('div', {}, h('h3', {}, p.name), h('p', {}, p.detail))));
}

// ---------- Location panel ----------

function row({ icon, name, detail, active, onSelect, actions = [] }) {
  return h('div', { class: 'row' + (active ? ' active' : '') },
    h('button', { class: 'row-main', type: 'button', onclick: onSelect },
      h('span', { class: 'row-icon', 'aria-hidden': 'true' }, icon),
      h('span', { class: 'row-text' },
        h('span', { class: 'row-name' }, name),
        detail ? h('span', { class: 'row-detail' }, detail) : null)),
    actions.map((a) => h('button', { class: 'row-action ' + (a.class || ''), type: 'button', title: a.title, 'aria-label': a.title, onclick: a.onclick }, a.label)));
}

export function renderLocationList({ saved, place, gps, gpsMessage }, handlers) {
  const rows = [
    row({
      icon: '📍',
      name: 'My location',
      detail: gps
        ? [place?.kind === 'gps' && place.near ? `Near ${place.near}` : '', sourceLabel(gps)].filter(Boolean).join(' · ')
        : gpsMessage || 'Waiting for location…',
      active: place?.kind === 'gps',
      onSelect: handlers.selectGps,
    }),
    ...saved.map((l) => row({
      icon: '★',
      name: l.name,
      detail: l.detail,
      active: place?.kind === 'saved' && place.id === l.id,
      onSelect: () => handlers.selectSaved(l.id),
      actions: [{ label: '✕', title: `Delete ${l.name}`, class: 'delete', onclick: () => handlers.deleteSaved(l.id) }],
    })),
  ];
  if (!saved.length) rows.push(h('p', { class: 'muted small' }, 'No saved locations yet. Search above, then tap ☆ to save one.'));
  $('locList').replaceChildren(...rows);
}

const KIND = { airport: 'Airport', station: 'Weather station', coords: '', place: '' };

export function renderSearchResults(results, handlers) {
  $('searchResults').replaceChildren(...results.map((r) => row({
    icon: r.kind === 'airport' || r.kind === 'station' ? '✈' : '⌖',
    name: r.name,
    detail: [KIND[r.kind], r.detail].filter(Boolean).join(' · '),
    onSelect: () => handlers.view(r),
    actions: [{ label: '☆ Save', title: `Save ${r.name}`, onclick: () => handlers.save(r) }],
  })));
}

export function renderSearchMessage(text) {
  $('searchResults').replaceChildren(h('p', { class: 'muted small' }, text));
}

// ---------- Footer and toast ----------

export function renderStatus({ obs, forecast, timeZone, failed, alertsAt }) {
  const parts = [];
  if (timeZone) parts.push(`Local time ${fmtTime(new Date(), timeZone)}`);
  if (obs) parts.push(`Observation ${fmtTime(obs.time, timeZone)}`);
  if (forecast) parts.push(`Forecast issued ${fmtTime(forecast.issued, timeZone)}`);
  if (alertsAt) parts.push(`Warnings checked ${fmtTime(new Date(alertsAt), timeZone)}`);
  if (failed) parts.push('⚠ Last refresh failed; showing earlier data');
  $('status').textContent = parts.join(' · ');
}

let toastTimer;
export function toast(message, action) {
  const el = $('toast');
  clearTimeout(toastTimer);
  el.replaceChildren(
    h('span', {}, message),
    action ? h('button', { class: 'btn link', type: 'button', onclick: () => { el.hidden = true; action.onclick(); } }, action.label) : null);
  el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, 7000);
}
