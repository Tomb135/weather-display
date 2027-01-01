// The conductor: keeps track of what's on screen, decides when to fetch, and wires up the buttons.
//
// Flow for any location:
//   showPlace() → nws.getPoint() → refreshObs() + refreshForecast() → render
// A timer then refreshes observations every 10 minutes and the forecast every 30.

import * as store from './locations.js';
import * as nws from './nws.js';
import { getTempestConditions } from './tempest.js';
import { initLock, drawLock } from './lock.js';
import { getTaf } from './taf.js';
import { getAlerts, inEffect } from './alerts.js';
import { renderAlerts, initAlertWindow } from './alerts-view.js';
import { rememberWeather, recallWeather } from './lastseen.js';
import { initMap, showMap, hideMap, updateMap, refreshMap, showAlertArea } from './map.js';
import { updatePollen } from './pollen.js';
import { searchPlaces } from './geocode.js';
import { watchPosition } from './gps.js';
import { distanceKm } from './units.js';
import * as ui from './render.js';

const OBS_EVERY_MS = 10 * 60 * 1000;
const TEMPEST_EVERY_MS = 2 * 60 * 1000; // the home station reports every minute
const TAF_EVERY_MS = 9 * 60 * 1000; // TAFs come every 6 h, but can be amended any time
const ALERTS_EVERY_MS = 2 * 60 * 1000;
const ALERTS_SLOW_MS = 3000; // say "Checking…" only if it takes longer than this
const NEARBY_KM = 16; // while driving, keep showing the alerts of a few miles back until the new ones arrive
const FORECAST_EVERY_MS = 30 * 60 * 1000;
const SHARE_EVERY_MS = 5 * 60 * 1000; // pick up places saved on other devices
const MOVED_KM = 3.2; // ~2 miles: GPS moves less than this don't trigger a reload

// The home Tempest station. Its readings come through /api/tempest (the laptop's local server, or
// online the Cloudflare Worker, for unlocked devices), which holds the private token. If Tempest can't be reached, Home falls back to NWS weather for the
// town. Town center only here: never put the actual home address or coordinates in this repo.
const HOME = {
  name: 'Durango Tempest',
  detail: 'Your Tempest station · Durango, CO',
  lat: 37.2753,
  lon: -107.8801,
};

const state = {
  // What you chose: { kind: 'gps' } (follow My location), { kind: 'saved', id }, or { kind: 'search' }
  // (a looked-up place). Only 'gps' follows position updates; 'search' isn't remembered across reloads.
  selection: store.getSelection(),
  place: null, // on screen: { kind: 'gps'|'saved'|'search', id?, name, detail, lat, lon, near }
  gps: null,
  gpsMessage: '',
  point: null,
  obs: null,
  taf: null, // airport forecast: the station's own, or the nearest one
  tafTriedAt: 0,
  grid: null,
  forecast: null,
  obsTriedAt: 0,
  forecastTriedAt: 0,
  obsAt: 0, // when fresh data last arrived; 0 = what's on screen is remembered from before
  forecastAt: 0,
  earlier: null, // time of the remembered weather, while that's what the card shows
  pointReused: false,
  failed: false,
  alerts: [], // warnings, watches and advisories for this place
  alertsAt: 0, // when they were last checked successfully; 0 = not yet
  alertsTriedAt: 0,
  alertsTrouble: '',
  openDay: null,
  sharing: false, // does this device share its saved places? (unlocked)
  sharedAt: 0,
  windUnit: readPref('wd.windUnit', 'mph'),
  load: 0, // bumps for every new place, so a slow answer for an old place gets ignored
};

function readPref(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}
function writePref(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage blocked: fine */ }
}

// ---------- Drawing helpers ----------

function drawHeader() {
  ui.renderHeader(state.place, state.gps);
  // Highlight the shortcut button for what's on screen.
  document.getElementById('homeBtn').classList.toggle('active', state.place?.kind === 'home');
  document.getElementById('hereBtn').classList.toggle('active', state.selection.kind === 'gps');
  updateMap({ place: state.place, gps: state.gps, timeZone: state.point?.timeZone });
}

/** Switch between the two screens: 'weather' or 'map'. Remembered, so a kiosk restart comes back to it. */
function openScreen(name) {
  const onMap = name === 'map';
  document.body.classList.toggle('on-map', onMap);
  document.getElementById('weatherView').hidden = onMap;
  document.querySelector('footer').hidden = onMap;
  document.getElementById('mapView').hidden = !onMap;
  for (const [id, on] of [['tabWeather', !onMap], ['tabMap', onMap]]) {
    document.getElementById(id).classList.toggle('active', on);
    document.getElementById(id).setAttribute('aria-current', on ? 'page' : 'false');
  }
  writePref('wd.screen', name);
  if (onMap) showMap();
  else hideMap();
}
function drawPanel() {
  ui.renderLocationList(
    { saved: store.listSaved(), place: state.place, gps: state.gps, gpsMessage: state.gpsMessage },
    { selectGps, selectSaved, deleteSaved },
  );
}
function drawCurrent() {
  if (state.obs) {
    ui.renderCurrent(state.obs, state.grid, {
      taf: state.taf,
      earlier: state.earlier,
      failed: state.failed,
      windUnit: state.windUnit,
      isGps: state.place?.kind === 'gps',
      place: state.place,
      gps: state.gps,
      timeZone: state.point?.timeZone,
    });
  }
}
function drawForecast() {
  if (!state.forecast) return;
  const days = nws.groupDays(state.forecast.periods, 5);
  ui.renderForecast(days, state.point?.timeZone, state.openDay, (i) => {
    state.openDay = state.openDay === i ? null : i;
    drawForecast();
  });
}
function drawAlerts() {
  renderAlerts(state.alerts.filter(inEffect), { timeZone: state.point?.timeZone, windUnit: state.windUnit, trouble: state.alertsTrouble });
}
/** The juniper line. Waits for the point, which knows the local time zone. */
function drawPollen(options) {
  updatePollen(state.point ? state.place : null, state.point?.timeZone, options);
}
function drawStatus() {
  ui.renderStatus({ obs: state.obs, forecast: state.forecast, timeZone: state.point?.timeZone, failed: state.failed, alertsAt: state.alertsAt });
}

// ---------- Loading weather ----------

function showPlace(place) {
  // Seen this place a short while ago? Start with that weather, clearly marked, and update it.
  const last = recallWeather(place, MOVED_KM);
  const drivingOn = place.kind === 'gps' && state.place?.kind === 'gps' && distanceKm(place, state.place) < NEARBY_KM;
  if (!drivingOn) state.alerts = [];
  Object.assign(state, { alertsAt: 0, alertsTriedAt: 0, alertsTrouble: '' });
  Object.assign(state, {
    place, point: null, obs: last?.obs ?? null, taf: last?.taf ?? null, grid: last?.grid ?? null, forecast: last?.forecast ?? null,
    obsTriedAt: 0, tafTriedAt: 0, forecastTriedAt: 0, obsAt: 0, forecastAt: 0, failed: false, openDay: null,
    earlier: last?.at ?? null, pointReused: Boolean(last),
  });
  if (last) {
    usePoint(last.point);
    if (last.detail) place.detail = last.detail;
  }
  state.load++;
  refreshAlerts();
  drawHeader();
  drawPanel();
  drawStatus();
  drawPollen();
  if (state.obs) drawCurrent();
  else ui.renderCurrentMessage('Loading current conditions…');
  if (state.forecast) drawForecast();
  else ui.renderForecastMessage('Loading forecast…');
  if (state.point) { refreshObs(); refreshForecast(); }
  else loadPoint();
}

function usePoint(point) {
  const place = state.place;
  state.point = point;
  place.near = point.city ? `${point.city}, ${point.state}` : '';
  if (place.detail === 'Coordinates' && place.near) place.detail = `Coordinates · near ${place.near}`;
}

function rememberThis() {
  rememberWeather(state);
}

async function loadPoint() {
  const load = state.load;
  const place = state.place;
  try {
    const point = await nws.getPoint(place.lat, place.lon);
    if (load !== state.load) return;
    usePoint(point);
    drawAlerts(); // now in local time
    drawPollen();
    drawHeader();
    drawPanel();
  } catch (err) {
    if (load !== state.load) return;
    ui.renderCurrentMessage(err.message, true);
    ui.renderForecastMessage(err.message, true);
    return; // the timer will try again
  }
  refreshObs();
  refreshForecast();
}

/** Current conditions for the place on screen. Home uses the Tempest, with NWS as a fallback. */
async function getObservation() {
  const place = state.place;
  if (place.kind === 'home') {
    try {
      const obs = await getTempestConditions(place);
      place.detail = HOME.detail;
      return obs;
    } catch (err) {
      place.detail = err.locked
        ? 'Tempest locked on this device: tap the place name to unlock · NWS weather for Durango, CO'
        : `Tempest unavailable (${err.message.replace(/\.$/, '')}) · NWS weather for Durango, CO`;
    } finally {
      drawHeader();
    }
  }
  return nws.getCurrentConditions(state.point, place.lat, place.lon);
}

/** Warnings don't wait for anything else: they only need to know where you are. */
async function refreshAlerts() {
  const load = state.load;
  const { lat, lon } = state.place;
  state.alertsTriedAt = Date.now();
  drawAlerts();
  const slow = setTimeout(() => {
    if (load !== state.load || state.alertsAt || state.alertsTrouble) return;
    state.alertsTrouble = 'Checking for weather warnings…';
    drawAlerts();
  }, ALERTS_SLOW_MS);
  try {
    const alerts = await getAlerts(lat, lon);
    if (load !== state.load) return;
    Object.assign(state, { alerts, alertsAt: Date.now(), alertsTrouble: '' });
  } catch {
    if (load !== state.load) return;
    state.alertsTrouble = `Couldn’t check for weather warnings${state.alertsAt ? ` since ${ui.fmtTime(new Date(state.alertsAt), state.point?.timeZone)}` : ''}. Trying again every minute.`;
  } finally {
    clearTimeout(slow);
  }
  drawAlerts();
  drawStatus();
}

async function refreshObs() {
  const load = state.load;
  state.obsTriedAt = Date.now();
  try {
    const obs = await getObservation();
    if (load !== state.load) return;
    state.obs = obs;
    state.obsAt = Date.now();
    state.earlier = null;
    state.failed = false;
    drawCurrent();
    rememberThis();
    refreshTaf();
  } catch (err) {
    if (load !== state.load) return;
    if (state.obs) {
      state.failed = true; // keep showing the last good report
      drawCurrent();
    } else ui.renderCurrentMessage(err.message, true);
  }
  drawStatus();
}

/** The TAF comes after the current conditions: it never holds them up, and it's fine without one. */
async function refreshTaf() {
  const station = state.obs.station;
  const sameStation = state.taf && (!state.taf.own || state.taf.station.id === station.id);
  const expired = state.taf && state.taf.ends <= new Date();
  if (Date.now() - state.tafTriedAt < TAF_EVERY_MS && (sameStation || !state.taf) && !expired) return;
  const load = state.load;
  state.tafTriedAt = Date.now();
  try {
    const taf = await getTaf(state.point, state.place, station);
    if (load !== state.load) return;
    state.taf = taf;
    rememberThis();
  } catch {
    if (load !== state.load) return;
    if (expired || !sameStation) state.taf = null;
  }
  drawCurrent();
}

async function refreshForecast() {
  const load = state.load;
  state.forecastTriedAt = Date.now();
  const [forecast, grid] = await Promise.allSettled([
    nws.getForecast(state.point.forecastUrl),
    nws.getGridNow(state.point.gridUrl),
  ]);
  if (load !== state.load) return;
  if (forecast.status === 'fulfilled') {
    state.forecast = forecast.value;
    state.forecastAt = Date.now();
    state.pointReused = false;
    drawForecast();
  } else if (state.pointReused && forecast.reason.status === 404) {
    // NWS redrew its map since yesterday: look this spot up again.
    Object.assign(state, { point: null, pointReused: false });
    loadPoint();
    return;
  } else if (state.forecast) {
    state.failed = true;
  } else {
    ui.renderForecastMessage(forecast.reason.message, true);
  }
  if (grid.status === 'fulfilled') {
    state.grid = grid.value;
    drawCurrent(); // the grid supplies the elevation label and the forecast sky cover
  }
  rememberThis();
  drawStatus();
}

/** Runs every minute: refreshes what's due, retries after failures, and updates "x min ago". */
function tick() {
  refreshMap(); // does nothing unless the map is on screen
  if (state.sharing && Date.now() - state.sharedAt > SHARE_EVERY_MS) sharePlaces();
  if (!state.place) return;
  const now = Date.now();
  if (now - state.alertsTriedAt > (state.alertsTrouble ? 50000 : ALERTS_EVERY_MS - 5000)) refreshAlerts();
  else drawAlerts(); // some may have just ended
  if (!state.point) {
    if (now - state.obsTriedAt > 60000) { state.obsTriedAt = now; loadPoint(); }
    return;
  }
  const obsEvery = state.obs?.source === 'tempest' ? TEMPEST_EVERY_MS : OBS_EVERY_MS;
  if (now - state.obsTriedAt > (state.obs && !state.earlier ? obsEvery : 60000)) refreshObs();
  if (now - state.forecastTriedAt > (state.forecastAt ? FORECAST_EVERY_MS : 60000)) refreshForecast();
  drawCurrent();
  drawPollen();
  drawStatus();
}

// ---------- GPS ----------

const gpsPlace = (fix) => ({ kind: 'gps', name: 'My location', detail: '', lat: fix.lat, lon: fix.lon });

function onGpsFix(fix) {
  state.gps = fix;
  state.gpsMessage = '';
  if (state.selection.kind === 'gps') {
    const p = state.place;
    if (!p || p.kind !== 'gps' || distanceKm(p, fix) > MOVED_KM) {
      showPlace(gpsPlace(fix));
      return;
    }
  }
  drawHeader(); // "N mi DIR of you" depends on this fix
  drawCurrent();
  drawPanel();
}

function onGpsError(message) {
  state.gpsMessage = message;
  if (state.selection.kind === 'gps' && !state.place) {
    ui.renderCurrentMessage(message, true);
    ui.renderForecastMessage('Tap the location name at the top to search for a place or pick a saved one.');
  }
  drawPanel();
}

// ---------- Location actions ----------

function selectGps() {
  state.selection = { kind: 'gps' };
  store.setSelection(state.selection);
  closePanel();
  if (state.gps) {
    showPlace(gpsPlace(state.gps));
  } else {
    // No fix yet: clear the previous place's data so nothing stale stays on screen.
    Object.assign(state, { place: null, point: null, obs: null, taf: null, tafTriedAt: 0, alerts: [], alertsAt: 0, alertsTrouble: '', grid: null, forecast: null, failed: false, earlier: null, obsAt: 0, forecastAt: 0 });
    state.load++;
    drawHeader();
    drawAlerts();
    drawPollen();
    drawStatus();
    ui.renderCurrentMessage(state.gpsMessage || 'Finding your location…', Boolean(state.gpsMessage));
    ui.renderForecastMessage('');
  }
}

function selectHome() {
  state.selection = { kind: 'home' };
  store.setSelection(state.selection);
  closePanel();
  showPlace({ kind: 'home', ...HOME });
}

function selectSaved(id) {
  const loc = store.getSaved(id);
  if (!loc) return;
  state.selection = { kind: 'saved', id };
  store.setSelection(state.selection);
  closePanel();
  showPlace({ kind: 'saved', id, name: loc.name, detail: loc.detail, lat: loc.lat, lon: loc.lon });
}

function viewResult(result) {
  const existing = store.findSavedNear(result.lat, result.lon);
  if (existing) return selectSaved(existing.id);
  closePanel();
  state.selection = { kind: 'search' }; // stop following My location while you look at this place
  showPlace({ kind: 'search', name: result.name, detail: result.detail, lat: result.lat, lon: result.lon });
}

/** Share the saved places with the other devices, then redraw if the list changed. */
async function sharePlaces() {
  state.sharedAt = Date.now();
  const result = await store.syncPlaces();
  state.sharing = result !== 'locked';
  if (result !== 'changed') return;
  const p = state.place;
  if (p?.kind === 'saved' && !store.getSaved(p.id)) {
    const same = store.findSavedNear(p.lat, p.lon); // another device had saved the same spot
    if (same) {
      Object.assign(p, { id: same.id, name: same.name });
      state.selection = { kind: 'saved', id: same.id };
      store.setSelection(state.selection);
    } else {
      // Deleted on another device: keep showing its weather, just as an unsaved place.
      p.kind = 'search';
      delete p.id;
      state.selection = { kind: 'search' };
      store.setSelection({ kind: 'gps' });
    }
  }
  drawHeader();
  drawPanel();
}

function saveResult(result) {
  try {
    const entry = store.saveLocation(result);
    ui.toast(`Saved ${entry.name}`);
    selectSaved(entry.id);
    sharePlaces();
  } catch (err) {
    ui.toast(err.message);
  }
}

/** The ☆ Save button in the top bar: saves the place currently on screen. */
function saveCurrentPlace() {
  const p = state.place;
  if (!p || p.kind !== 'search') return;
  try {
    const entry = store.saveLocation(p);
    Object.assign(p, { kind: 'saved', id: entry.id });
    state.selection = { kind: 'saved', id: entry.id };
    store.setSelection(state.selection);
    drawHeader();
    drawPanel();
    ui.toast(`Saved ${entry.name}`);
    sharePlaces();
  } catch (err) {
    ui.toast(err.message);
  }
}

function deleteSaved(id) {
  const undo = store.deleteLocation(id);
  if (!undo) return;
  sharePlaces();
  const wasOnScreen = state.place?.kind === 'saved' && state.place.id === id;
  if (wasOnScreen) {
    // Keep showing its weather, just as an unsaved place.
    state.place.kind = 'search';
    delete state.place.id;
  }
  if (state.selection.kind === 'saved' && state.selection.id === id) {
    store.setSelection({ kind: 'gps' }); // next time the app opens, start on My location
    // ...but for now keep showing the deleted place instead of jumping to My location.
    state.selection = wasOnScreen ? { kind: 'search' } : { kind: 'gps' };
  }
  drawHeader();
  drawPanel();
  ui.toast(`Deleted ${undo.entry.name}`, {
    label: 'Undo',
    onclick: () => {
      store.undoDelete(undo);
      sharePlaces();
      const p = state.place;
      if (p?.kind === 'search' && p.lat === undo.entry.lat && p.lon === undo.entry.lon) {
        Object.assign(p, { kind: 'saved', id: undo.entry.id });
        state.selection = { kind: 'saved', id: undo.entry.id };
        store.setSelection(state.selection);
      }
      drawHeader();
      drawPanel();
    },
  });
}

// ---------- Panel and search ----------

const panel = document.getElementById('panel');
const placeBtn = document.getElementById('placeBtn');
const searchInput = document.getElementById('searchInput');

function openPanel() {
  drawPanel();
  drawLock();
  sharePlaces();
  panel.hidden = false;
  placeBtn.setAttribute('aria-expanded', 'true');
  searchInput.focus();
}
function closePanel() {
  panel.hidden = true;
  placeBtn.setAttribute('aria-expanded', 'false');
}

let searchSeq = 0;
async function runSearch(query) {
  const seq = ++searchSeq;
  if (!query.trim()) { ui.renderSearchResults([], {}); return; }
  ui.renderSearchMessage('Searching…');
  try {
    const results = await searchPlaces(query);
    if (seq !== searchSeq) return;
    if (results.length) ui.renderSearchResults(results, { view: viewResult, save: saveResult });
    else ui.renderSearchMessage('No US matches. Try a town, ZIP code, airport ID (KPHX) or "lat, lon".');
  } catch (err) {
    if (seq === searchSeq) ui.renderSearchMessage(err.message);
  }
}

// ---------- Start-up ----------

function init() {
  placeBtn.addEventListener('click', () => (panel.hidden ? openPanel() : closePanel()));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });
  document.addEventListener('click', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !placeBtn.contains(e.target)) closePanel();
  });
  document.getElementById('searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    runSearch(searchInput.value);
  });
  document.getElementById('saveBtn').addEventListener('click', saveCurrentPlace);
  document.getElementById('homeBtn').addEventListener('click', selectHome);
  document.getElementById('hereBtn').addEventListener('click', selectGps);
  initAlertWindow((alert) => {
    if (!document.body.classList.contains('on-map')) openScreen('map');
    showAlertArea(alert);
  });
  initLock(() => {
    if (state.point) refreshObs(); // unlocking brings Tempest + airport reports...
    drawPollen({ retry: true }); // ...the juniper line...
    sharePlaces(); // ...and the shared saved places
  });
  sharePlaces();

  const unitBtn = document.getElementById('unitBtn');
  unitBtn.textContent = state.windUnit;
  unitBtn.addEventListener('click', () => {
    state.windUnit = state.windUnit === 'mph' ? 'kt' : 'mph';
    writePref('wd.windUnit', state.windUnit);
    unitBtn.textContent = state.windUnit;
    drawCurrent();
    drawAlerts();
  });

  document.getElementById('refreshBtn').addEventListener('click', () => {
    refreshMap();
    if (!state.place) return;
    refreshAlerts();
    if (!state.point) loadPoint();
    else { refreshObs(); refreshForecast(); }
  });

  setInterval(tick, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); sharePlaces(); } });

  if (state.selection.kind === 'saved') {
    selectSaved(state.selection.id);
  } else if (state.selection.kind === 'home') {
    selectHome();
  } else {
    drawHeader();
    ui.renderCurrentMessage('Finding your location…');
    ui.renderForecastMessage('');
  }
  drawPanel();

  initMap();
  document.getElementById('tabWeather').addEventListener('click', () => openScreen('weather'));
  document.getElementById('tabMap').addEventListener('click', () => openScreen('map'));
  openScreen(readPref('wd.screen', 'weather'));

  watchPosition(onGpsFix, onGpsError);
}

init();
