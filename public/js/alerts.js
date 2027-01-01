// Weather warnings, watches and advisories from the National Weather Service.
//
// Two questions, both answered by api.weather.gov:
//   getAlerts(lat, lon)    everything in effect for one spot → the banner
//   getUrgentWarnings()    the urgent warnings of the whole country, with outlines → the map
//
// Only these three go on the map, because they're drawn around the storm itself. Wind advisories,
// watches and the like cover whole counties, so they're in the banner only.

import { getJson } from './nws.js';

const ACTIVE = 'https://api.weather.gov/alerts/active?status=actual&message_type=alert,update';
export const URGENT = {
  'Tornado Warning': '#d4002a',
  'Severe Thunderstorm Warning': '#f07800',
  'Flash Flood Warning': '#0057d9',
};

export async function getAlerts(lat, lon) {
  let json;
  try {
    json = await getJson(`${ACTIVE}&point=${lat.toFixed(4)},${lon.toFixed(4)}`);
  } catch (err) {
    if (err.status === 400) return []; // outside the US: NWS has no warnings there
    throw err;
  }
  return tidy(json.features);
}

export async function getUrgentWarnings() {
  const json = await getJson(`${ACTIVE}&event=${encodeURIComponent(Object.keys(URGENT).join(','))}`);
  return tidy(json.features).filter((a) => a.outline);
}

/** Unpacks the NWS answer, drops what's over, and puts the most serious first. */
export function tidy(features) {
  if (!Array.isArray(features)) throw new Error('The weather service sent an unexpected answer.');
  const byId = new Map(features.map((f) => [f.properties.id, toAlert(f)]));
  return [...byId.values()].filter(inEffect).sort((a, b) => a.rank - b.rank || (a.ends ?? Infinity) - (b.ends ?? Infinity));
}

export const inEffect = (alert) => !alert.ends || alert.ends > new Date();

function toAlert({ properties: p, geometry }) {
  const date = (text) => (text ? new Date(text) : null);
  const level = levelOf(p);
  // "expires" is when the message runs out, "ends" when the weather does. Some have no end yet:
  // river floods run "until further notice", but a short statement simply ends with its message.
  const openEnded = !p.ends && !/Statement/.test(p.event);
  return {
    id: p.id,
    event: p.event,
    level,
    rank: (p.event === 'Tornado Warning' ? 0 : URGENT[p.event] ? 1 : { warning: 2, watch: 3, advisory: 4 }[level]),
    starts: date(p.onset ?? p.effective),
    ends: openEnded ? null : date(p.ends ?? p.expires),
    gustMph: gustOf(p),
    headline: p.parameters?.NWSheadline?.[0] ?? p.headline ?? '',
    area: p.areaDesc ?? '',
    description: p.description ?? '',
    instruction: p.instruction ?? '',
    office: p.senderName ?? '',
    sent: date(p.sent),
    outline: geometry,
    zones: (p.affectedZones ?? []).filter((url) => url.startsWith('https://api.weather.gov/zones/')),
  };
}

/** 'warning' (red: happening or about to), 'watch' (orange: possible) or 'advisory' (yellow: everything else). */
function levelOf(p) {
  if (/Warning|Emergency|Evacuation|Shelter/.test(p.event) || p.severity === 'Extreme') return 'warning';
  return /Watch/.test(p.event) ? 'watch' : 'advisory';
}

/** The strongest gust in the text, in mph, if it's a windy kind of alert and NWS gives a number. */
function gustOf(p) {
  if (!/Wind|Thunderstorm|Tornado|Blizzard|Dust|Hurricane|Tropical|Gale|Storm/.test(p.event)) return null;
  const text = `${p.parameters?.maxWindGust?.[0] ? `gusts ${p.parameters.maxWindGust[0]}. ` : ''}${p.description ?? ''}`.replace(/\s+/g, ' ');
  const found = [];
  const add = (n, unit) => found.push(Number(n) * (/^k/i.test(unit) ? 1.15078 : 1));
  // "gusts up to 55 mph", "gusts 35 to 45 mph", "gusting as high as 75 mph"
  for (const m of text.matchAll(/gust(?:s|ing)?\b(?: (?:of|from|up|to|as|high|near|around|over|between|and|exceeding|in|excess))* (\d+)(?: ?(?:to|-|and) ?(\d+))? ?(mph|knots?|kts?)\b/gi)) add(m[2] ?? m[1], m[3]);
  // "60 mph wind gusts"
  for (const m of text.matchAll(/(\d+) ?(mph|knots?|kts?) (?:wind )?gusts/gi)) add(m[1], m[2]);
  const top = Math.max(0, ...found);
  return top > 0 ? Math.round(top) : null;
}
