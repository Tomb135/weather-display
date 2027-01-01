// TAFs: airport forecasts, written by NWS forecasters about every 6 hours for roughly 700 airports.
//
// Most small airports have none. So: if the station on screen has a TAF, use that one; otherwise
// use the nearest airport within ~80 mi that has one. The page always says which airport it is,
// because a TAF only describes the area within about 5 miles of its own airport.
//
// Everything comes from NWS (api.weather.gov), which web pages may ask directly:
//   /products/types/TAF/locations             → which airports have TAFs
//   /products/types/TAF/locations/LAS/latest  → the newest one for KLAS

import { getJson, listAirportsNear } from './nws.js';

const API = 'https://api.weather.gov/products/types/TAF/locations';
const TRIES = 3; // if the nearest airport's TAF has expired, look at the next ones

let airportsWithTaf = null; // the list, fetched once per visit

async function hasTaf() {
  airportsWithTaf ??= getJson(API).then((j) => new Set(Object.keys(j.locations)));
  try {
    return await airportsWithTaf;
  } catch (err) {
    airportsWithTaf = null; // don't keep a failure
    throw err;
  }
}

/** NWS uses 3 letters here: KLAS → LAS, PANC (Anchorage) → ANC. Anything else has no TAF. */
const shortId = (id) => (/^[KP][A-Z]{3}$/.test(id) ? id.slice(1) : '');

/**
 * The TAF for the station on screen, or the nearest one. Returns null if there's none in range.
 * { station, own, issued, ends, amended, text }   own = it's the station on screen
 */
export async function getTaf(point, place, obsStation) {
  const list = await hasTaf();
  const known = (s) => list.has(shortId(s.id));
  if (obsStation && known(obsStation)) {
    const taf = await latestTaf(obsStation);
    if (taf) return { ...taf, station: obsStation, own: true };
  }
  const airports = (await listAirportsNear(point, place.lat, place.lon)).filter((s) => known(s) && s.id !== obsStation?.id);
  for (const station of airports.slice(0, TRIES)) {
    const taf = await latestTaf(station);
    if (taf) return { ...taf, station, own: false };
  }
  return null;
}

async function latestTaf(station) {
  try {
    const p = await getJson(`${API}/${shortId(station.id)}/latest`);
    return parseTaf(p.productText, new Date(p.issuanceTime));
  } catch {
    return null;
  }
}

/** Takes the TAF out of the message around it. Returns null if it's empty or no longer valid. */
export function parseTaf(message, issued, now = new Date()) {
  const m = (message || '').match(/\bTAF(?:\s+(AMD|COR))?\s+([KP][A-Z]{3}\s+\d{6}Z\s+\d{4}\/(\d{2})(\d{2})\b[^=]*)/);
  if (!m) return null; // "NIL" (not issued) has no valid period
  // "0106/0206" = from day 01 06Z to day 02 06Z. An end day before the issue day is next month.
  const [, amended, body, day, hour] = m;
  const month = issued.getUTCMonth() + (Number(day) < issued.getUTCDate() ? 1 : 0);
  const ends = new Date(Date.UTC(issued.getUTCFullYear(), month, Number(day), Number(hour)));
  if (ends <= now || /\b(CNL|NIL)\b/.test(body)) return null;
  // One change per line, as pilots are used to reading it.
  const lines = body.trim().split('\n').map((l) => l.trim()).filter(Boolean);
  const text = lines.map((l) => (/^(FM|TEMPO|PROB|BECMG)/.test(l) ? `  ${l}` : l)).join('\n');
  return { issued, ends, amended: amended === 'AMD', text };
}
