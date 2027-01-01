// The juniper pollen line under the forecast: one circle per day, colored by level.
//
//   hollow = none · green = low · yellow = moderate · orange = high · red = very high
//
// The numbers come through /api/pollen, because the server holds the private Atmospore key. The line
// stays hidden on devices that aren't unlocked. It says "trial" until spring shows whether Atmospore
// really covers the junipers of the Southwest: zero may also mean "not covered".

import { h } from './render.js';
import { distanceKm } from './units.js';

const KEY = 'wd.pollen.v1';
const FRESH_MS = 6 * 3600 * 1000;
const KEEP_MS = 24 * 3600 * 1000; // Atmospore's limit for keeping an answer
const RETRY_MS = 30 * 60 * 1000;
const SAME_SPOT_KM = 12; // the forecast is regional: no need to ask again every few miles

let shown = null; // { place, timeZone } on screen
let last = null; // the last request: { place, at, trouble }

function remembered(place) {
  try {
    const list = JSON.parse(localStorage.getItem(KEY)) ?? [];
    return list.find((e) => Date.now() - e.at < KEEP_MS && distanceKm(e, place) < SAME_SPOT_KM) ?? null;
  } catch {
    return null;
  }
}

function remember({ lat, lon }, days) {
  try {
    const others = (JSON.parse(localStorage.getItem(KEY)) ?? []).filter((e) => Date.now() - e.at < KEEP_MS && distanceKm(e, { lat, lon }) >= SAME_SPOT_KM);
    localStorage.setItem(KEY, JSON.stringify([{ lat, lon, days, at: Date.now() }, ...others].slice(0, 10)));
  } catch { /* storage full or blocked: it just asks again next time */ }
}

/** Draws the line for this place and gets new numbers when they're due. No place = hide it. */
export async function updatePollen(place, timeZone, { retry = false } = {}) {
  shown = place ? { place, timeZone } : null;
  draw();
  if (!place) return;
  const known = remembered(place);
  if (known && Date.now() - known.at < FRESH_MS) return;
  const justAsked = last && Date.now() - last.at < RETRY_MS && distanceKm(last.place, place) < SAME_SPOT_KM;
  if (justAsked && !retry) return;

  const request = { place, at: Date.now(), trouble: '' };
  last = request;
  try {
    const res = await fetch(`/api/pollen?lat=${place.lat.toFixed(1)}&lon=${place.lon.toFixed(1)}`, { cache: 'no-store' });
    if (res.ok) remember(place, (await res.json()).days);
    else if (res.status !== 401 && res.status !== 404) request.trouble = 'not available right now'; // 401 = locked, 404 = no key saved
  } catch {
    request.trouble = 'not available right now';
  }
  draw();
}

function draw() {
  const box = document.getElementById('pollen');
  const today = shown && new Intl.DateTimeFormat('en-CA', { timeZone: shown.timeZone }).format(); // 2027-01-01
  const days = shown ? (remembered(shown.place)?.days ?? []).filter((d) => d.date >= today).slice(0, 7) : [];
  const trouble = shown && last && distanceKm(last.place, shown.place) < SAME_SPOT_KM ? last.trouble : '';
  box.hidden = !days.length && !trouble;
  if (box.hidden) return;

  const level = (d) => (d.value > 0 ? d.level : 'none');
  const now = !days.length ? trouble : days.every((d) => !d.value) ? 'none forecast' : `${level(days[0])} today`;
  box.replaceChildren(
    h('span', { class: 'pollen-name' }, '🌲 Juniper ',
      h('span', { class: 'muted small' }, h('span', { class: days.length ? 'pollen-now' : '' }, `${now} · `), 'trial')),
    h('span', { class: 'pollen-days' }, ...days.map((d) => {
      const noon = new Date(`${d.date}T12:00:00Z`);
      const day = (weekday) => noon.toLocaleDateString('en-US', { weekday, timeZone: 'UTC' });
      const text = `${day('long')}: ${level(d)}`;
      return h('span', { class: `pollen-day ${level(d).replace(' ', '-')}`, role: 'img', title: text, 'aria-label': text }, day('narrow'));
    })),
  );
}
