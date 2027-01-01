// The Map screen: one slider from the past hour of live radar, through now, into the next hours of
// forecast, on a street-style map.
//
// The pieces:
//   1. MapLibre (public/vendor/maplibre): draws the map and handles panning and zooming. It's big
//      (~1 MB), so it's only loaded the first time the Map screen is opened.
//   2. OpenFreeMap: the base map (land, roads, town names). Free, no key.
//   3. Radar pictures from the National Weather Service: all radars combined into one picture of the
//      country every ~2 minutes (MRMS), with false echoes like birds and hills filtered out.
//   4. The forecast, hour by hour: see forecast.js. If it can't be reached, the radar works alone.
//   5. Outlines of urgent warnings: see warning-outlines.js.
//
// The loop works like a flip book: every radar time is its own see-through layer on the map. All
// are invisible except one, and "playing" just changes which one you see. The forecast has a
// single layer that is told which hour to draw.

import { createForecast } from './forecast.js';
import { COLORS } from './forecast-layer.js';
import { createOutlines } from './warning-outlines.js';
import { createArea, AREA_LAYER } from './alert-area.js';

// Always the light map, also when the device is in dark mode: rain colors are easier to read on it.
// (The dark one is https://tiles.openfreemap.org/styles/dark)
const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const RADAR_SERVER = 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows?service=WMS';
const TIMES_URL = `${RADAR_SERVER}&version=1.3.0&request=GetCapabilities`; // lists the available times
// MapLibre fills in {bbox-epsg-3857}, the corners of the tile it wants.
const TILE_URL = `${RADAR_SERVER}&version=1.1.1&request=GetMap&layers=conus_bref_qcd&styles=&format=image/png&transparent=true`
  + '&srs=EPSG:3857&width=512&height=512&bbox={bbox-epsg-3857}&time=';
const RADAR_BOUNDS = [-130, 20, -60, 55]; // the lower 48 states
const RADAR_OPACITY = 0.75;
const START_ZOOM = 7.5; // a few hundred miles across on a tablet, about 80 on a phone

const STEP_MS = 5 * 60 * 1000; // one picture per 5 minutes is plenty for a loop
const LOOP_MINUTES = 60;
const FRAME_MS = { radar: 350, forecast: 600 }; // how long each picture shows while playing
const LAST_FRAME_MS = 1500; // pause on the newest radar and at the end
const RETRY_MS = [700, 1500, 3000]; // waits between tries when a picture fails
const MAX_WAITS = 12; // wait this many turns for a slow picture, then skip it

const $ = (id) => document.getElementById(id);
// Older tablets (little memory) get a picture every 10 minutes instead of 5: half the work.
const frameGapMs = (navigator.deviceMemory || 8) <= 2 ? 2 * STEP_MS : STEP_MS;

let maplibre = null; // the library, once loaded
let map = null;
let opening = null; // the load in progress, so opening twice doesn't make two maps
let visible = false;
let frames = []; // everything on the slider, in order: { kind: 'radar' | 'forecast', time (UTC ms) }
let live = 0; // index of the newest radar picture; everything after it is forecast
let shown = 0; // index into frames
let playing = false;
let playTimer = null;
let waits = 0;
let view = { place: null, gps: null, timeZone: undefined }; // what app.js last told us
let centeredOn = null; // the place the map was last moved to
let following = true; // keep up with My location while driving, until the map is dragged by hand
let placeMarker = null;
let gpsMarker = null;

const forecast = createForecast({
  onPicture: (time) => { if (isForecast(frames[shown]) && frames[shown].time === time) drawForecast(); },
  onTrouble: () => { if (isForecast(frames[shown])) drawForecast(); },
});
const isForecast = (frame) => frame?.kind === 'forecast';
const area = createArea((label) => {
  $('mapArea').hidden = !label;
  if (!label) return;
  $('mapArea').className = `map-area ${label.level}`;
  $('mapAreaText').textContent = label.text;
});
const outlines = createOutlines({
  timeZone: () => view.timeZone,
  onTrouble: (trouble) => { $('mapWarnTrouble').hidden = !trouble; },
});

// ---------- Called by app.js ----------

export function initMap() {
  $('mapPlay').addEventListener('click', () => (playing ? pause() : play()));
  $('mapTime').addEventListener('input', (e) => { pause(); showFrame(Number(e.target.value)); });
  $('mapCenter').addEventListener('click', () => center(true));
  $('mapAreaClose').addEventListener('click', () => area.close());
  drawForecastKey();
}

/** Shade where an alert applies. The Map tab must be open (or opening). */
export async function showAlertArea(alert) {
  await showMap();
  if (!map) return; // showMap() has said why
  following = false; // look at the area, not at My location; ⌖ goes back
  await area.show(alert);
}

/** The Map tab was opened. */
export async function showMap() {
  visible = true;
  if (!map) {
    opening ??= openMap().finally(() => { opening = null; });
    try {
      await opening;
    } catch {
      message('The map couldn’t load. Check the internet connection, then tap ⟳ to try again.');
      return;
    }
  }
  if (!visible) return;
  map.resize();
  refreshRadar();
  drawPlaces();
}

/** The Map tab was left: stop the loop, so a hidden map uses no power or data. */
export function hideMap() {
  visible = false;
  pause();
  forecast.stop();
}

/** New place, new GPS position or new time zone. Cheap to call often. */
export function updateMap(next) {
  view = next;
  if (map && visible) { drawPlaces(); drawTime(); }
}

/** Load the newest radar if there is one. app.js calls this every minute; ⟳ calls it too. */
export function refreshMap() {
  if (!visible) return;
  if (map) refreshRadar();
  else showMap();
}

// ---------- The map itself ----------

async function openMap() {
  message('Loading map…');
  if (!maplibre) {
    maplibre = await import('../vendor/maplibre/maplibre-gl.mjs');
    maplibre.addProtocol('radar', fetchRadar);
  }
  const startPlace = view.place;
  const start = startPlace || view.gps;
  const m = new maplibre.Map({
    container: 'map',
    style: STYLE_URL,
    center: start ? [start.lon, start.lat] : [-98.5, 39.5], // no place yet: the whole country
    zoom: start ? START_ZOOM : 3.3,
    minZoom: 3,
    maxZoom: 12,
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: false,
  });
  m.touchZoomRotate.disableRotation(); // keep north up
  m.on('dragstart', () => { following = false; });
  m.addControl(new maplibre.NavigationControl({ showCompass: false }), 'top-right');
  m.addControl(new maplibre.AttributionControl({ compact: true }), 'top-left');
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 20000);
      m.once('load', () => { clearTimeout(timer); resolve(); });
    });
  } catch (err) {
    m.remove();
    throw err;
  }
  // Start with the map credits folded away behind their ⓘ button.
  const credits = m.getContainer().querySelector('.maplibregl-ctrl-attrib');
  credits?.classList.remove('maplibregl-compact-show');
  credits?.removeAttribute('open');
  map = m;
  const townNames = m.getStyle().layers.find((l) => l.type === 'symbol')?.id; // these stay on top
  area.addTo(m, townNames);
  outlines.addTo(m, townNames);
  const addForecast = () => { if (!m.getLayer(forecast.layer.id)) m.addLayer(forecast.layer, AREA_LAYER); };
  addForecast();
  // Phones sometimes reset the graphics chip while the app is in the background. MapLibre restores
  // its own layers after that, but not ours.
  m.on('webglcontextrestored', () => m.once('idle', () => { addForecast(); showFrame(shown); }));
  centeredOn = startPlace; // if a place turned up while loading, drawPlaces() moves there
  message('');
}

/**
 * Gets one radar tile. Weather servers have brief hiccups, so a failed tile is tried a few more
 * times before the map says anything. (Tile addresses start with "radar://", which isn't a real
 * kind of address: it's how MapLibre knows to ask this function.)
 */
async function fetchRadar({ url }, { signal }) {
  const address = url.replace('radar://', 'https://');
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(address, { signal });
      if (!res.ok) throw new Error(`Radar answered HTTP ${res.status}.`);
      const data = await res.arrayBuffer();
      if ($('mapMessage').textContent === RADAR_DOWN) message('');
      return { data };
    } catch (err) {
      if (signal.aborted) throw err; // the map moved on and no longer needs this tile
      if (attempt >= RETRY_MS.length) {
        message(RADAR_DOWN);
        throw err;
      }
      await new Promise((r) => setTimeout(r, RETRY_MS[attempt]));
    }
  }
}
const RADAR_DOWN = 'Some radar pictures aren’t loading right now.';

function message(text) {
  $('mapMessage').textContent = text;
  $('mapMessage').hidden = !text;
}

// ---------- Places on the map ----------

function dot(className, title) {
  const el = document.createElement('div');
  el.className = className;
  el.title = title;
  return el;
}

function drawPlaces() {
  const { place, gps } = view;
  gpsMarker = moveMarker(gpsMarker, gps, 'map-gps', 'You are here');
  // My location already has its blue dot; any other place gets a pin of its own.
  placeMarker = moveMarker(placeMarker, place && place.kind !== 'gps' ? place : null, 'map-place', 'Selected place');
  if (!place || place === centeredOn) return;
  const onlyMoved = place.kind === 'gps' && centeredOn?.kind === 'gps'; // same "My location", a few miles on
  if (!onlyMoved) center(false);
  else if (following) center(true, map.getZoom());
}

function moveMarker(marker, at, className, title) {
  if (!at) { marker?.remove(); return null; }
  const where = [at.lon, at.lat];
  if (marker) return marker.setLngLat(where);
  return new maplibre.Marker({ element: dot(className, title) }).setLngLat(where).addTo(map);
}

function center(smooth, zoom = START_ZOOM) {
  const p = view.place?.kind === 'gps' ? view.gps || view.place : view.place || view.gps;
  if (!map || !p) return;
  centeredOn = view.place;
  following = true;
  map[smooth ? 'easeTo' : 'jumpTo']({ center: [p.lon, p.lat], zoom });
}

// ---------- Radar pictures ----------

const frameId = (time) => `radar-${time}`;

/** The times NWS has pictures for (UTC ms, oldest first; about the last 2 hours). */
async function availableTimes() {
  const res = await fetch(TIMES_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Radar answered HTTP ${res.status}.`);
  const doc = new DOMParser().parseFromString(await res.text(), 'text/xml');
  const list = [...doc.getElementsByTagName('Dimension')].find((d) => d.getAttribute('name') === 'time')?.textContent || '';
  return list.split(',').map((s) => Date.parse(s.trim())).filter(Number.isFinite).sort((a, b) => a - b);
}

/**
 * Which pictures go in the loop: the last one before each 5-minute mark on the clock, plus the very
 * newest. Tying them to clock marks keeps the same pictures from one refresh to the next, so only
 * the new ones are downloaded.
 */
function pickFrames(times) {
  const newest = times.at(-1);
  const lastMark = Math.floor(newest / frameGapMs) * frameGapMs;
  const picked = new Set();
  for (let mark = lastMark - LOOP_MINUTES * 60000; mark <= lastMark; mark += frameGapMs) {
    const time = times.findLast((t) => t <= mark);
    if (time) picked.add(time);
  }
  picked.add(newest);
  return [...picked];
}

async function refreshRadar() {
  const forMap = map;
  outlines.refresh();
  area.tidy();
  forecast.check().then(() => { if (visible && frames.length) setFrames(frames.slice(0, live + 1).map((f) => f.time)); });
  let times = [];
  try {
    times = await availableTimes();
  } catch { /* reported below */ }
  if (map !== forMap || !visible) return; // the map was closed meanwhile
  if (!times.length) { message(RADAR_DOWN); return; }
  if ($('mapMessage').textContent === RADAR_DOWN) message('');
  setFrames(pickFrames(times));
}

/** Puts these radar times on the slider, followed by the forecast hours, and keeps your place. */
function setFrames(radarTimes) {
  const next = [
    ...radarTimes.map((time) => ({ kind: 'radar', time })),
    ...forecast.hours().filter((time) => time > radarTimes.at(-1)).map((time) => ({ kind: 'forecast', time })),
  ];
  const same = (a, b) => a.kind === b?.kind && a.time === b?.time;
  if (next.length === frames.length && next.every((f, i) => same(f, frames[i]))) {
    if (isForecast(frames[shown])) drawForecast(); // a newer run may have replaced its picture
    else drawTime();
    return;
  }
  const old = frames[shown];
  const wasLive = !old || shown === live;
  for (const f of frames) if (!isForecast(f) && !radarTimes.includes(f.time)) removeFrame(f.time);
  frames = next;
  live = radarTimes.length - 1;
  if (playing) frames.forEach(addFrame);
  $('mapTime').max = String(frames.length - 1);
  $('mapNow').hidden = live === frames.length - 1;
  $('mapNow').style.setProperty('--at', String((live + 0.5) / (frames.length - 1)));
  // Stay on the newest radar, or on the picture being looked at. If that one dropped off the
  // slider (time moved on), take the closest: the newest radar, or the next forecast hour.
  let index = frames.findIndex((f) => same(f, old));
  if (wasLive && !playing) index = live;
  else if (index < 0) index = isForecast(old) ? frames.findIndex((f) => isForecast(f) && f.time > old.time) : 0;
  showFrame(index < 0 ? live : index);
}

function addFrame({ kind, time }) {
  if (kind === 'forecast') return; // has its own layer
  const id = frameId(time);
  if (map.getSource(id)) return;
  map.addSource(id, {
    type: 'raster',
    tiles: [(TILE_URL + new Date(time).toISOString()).replace('https://', 'radar://')],
    tileSize: 512,
    bounds: RADAR_BOUNDS,
    maxzoom: 7, // the radar data has no finer detail; closer in, the map smooths it
    attribution: 'Radar: <a href="https://radar.weather.gov/" target="_blank" rel="noopener">National Weather Service</a>',
  });
  map.addLayer({
    id,
    type: 'raster',
    source: id,
    paint: { 'raster-opacity': 0, 'raster-opacity-transition': { duration: 0 }, 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
  }, AREA_LAYER); // under the warnings and town names, so they stay readable
}

function removeFrame(time) {
  const id = frameId(time);
  if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(id)) map.removeSource(id);
}

function showFrame(index) {
  if (!map || !frames.length) return;
  shown = Math.max(0, Math.min(index, frames.length - 1));
  addFrame(frames[shown]);
  frames.slice(0, live + 1).forEach(({ time }, i) => {
    const id = frameId(time);
    if (!map.getLayer(id)) return;
    map.setPaintProperty(id, 'raster-opacity', i === shown ? RADAR_OPACITY : 0);
    // While paused, switch the other pictures off completely: moving the map then loads just one.
    map.setLayoutProperty(id, 'visibility', playing || i === shown ? 'visible' : 'none');
  });
  $('mapTime').value = String(shown);
  drawTime();
  drawForecast();
}

/** Draws the forecast hour on the slider, or clears the forecast when the slider is on radar. */
async function drawForecast() {
  const frame = frames[shown];
  outlines.showAt(isForecast(frame) ? frame.time : null);
  if (!isForecast(frame)) {
    forecast.show(null);
    if (FORECAST_MESSAGES.includes($('mapMessage').textContent)) message('');
    return;
  }
  forecast.load(frame.time); // does nothing if everything is here already
  const ready = await forecast.prepare(frame.time).catch(() => null); // null: the picture is no good
  if (frame !== frames[shown]) return; // the slider moved on
  forecast.show(ready ? frame.time : null); // never leave another hour's picture up
  if (ready) { if (FORECAST_MESSAGES.includes($('mapMessage').textContent)) message(''); }
  else message(ready === null || forecast.failed ? FORECAST_DOWN : FORECAST_LOADING);
}
const FORECAST_LOADING = 'Loading forecast…';
const FORECAST_DOWN = 'The forecast isn’t loading right now.';
const FORECAST_MESSAGES = [FORECAST_LOADING, FORECAST_DOWN];

function drawForecastKey() {
  $('forecastKey').replaceChildren(...COLORS.map(({ name, stops }) => {
    const item = document.createElement('span');
    const bar = document.createElement('i');
    const from = stops[0][0];
    const range = stops.at(-1)[0] - from;
    bar.style.background = `linear-gradient(to right, ${stops.map(([dbz, color]) => `${color} ${Math.round(((dbz - from) / range) * 100)}%`).join(', ')})`;
    item.append(bar, name);
    return item;
  }));
}

function drawTime() {
  const frame = frames[shown];
  if (!frame) return;
  const { time } = frame;
  const ahead = isForecast(frame);
  const inZone = (options, t = time) => new Intl.DateTimeFormat('en-US', { ...options, timeZone: view.timeZone }).format(t);
  const day = inZone({ weekday: 'short' });
  const clock = (day === inZone({ weekday: 'short' }, Date.now()) ? '' : `${day} `) + inZone({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const min = Math.round(Math.abs(Date.now() - time) / 60000);
  const hours = Math.floor(min / 60);
  const ago = !ahead ? `${min} min ago` : `in ${[hours && `${hours} h`, (min % 60 || !hours) && `${min % 60} min`].filter(Boolean).join(' ')}`;
  $('mapKind').textContent = ahead ? 'Forecast' : 'Radar';
  $('mapKind').classList.toggle('is-forecast', ahead);
  $('radarKey').hidden = ahead;
  $('forecastKey').hidden = !ahead;
  $('mapClock').textContent = clock;
  $('mapAgo').textContent = shown === live ? `Latest · ${ago}${forecast.asked && live === frames.length - 1 ? ' · no forecast' : ''}` : ago;
  $('mapTime').setAttribute('aria-valuetext', `${ahead ? 'Forecast' : 'Radar'}, ${clock}, ${ago}`);
}

// ---------- The loop ----------

function play() {
  if (!map || !frames.length) return;
  playing = true;
  waits = 0;
  frames.forEach(addFrame); // the older pictures are only fetched once you press play
  forecast.load(); // and so is the forecast
  drawPlayButton();
  showFrame(shown); // turns all the pictures on, so they start loading
  playTimer = setTimeout(nextFrame, FRAME_MS[frames[shown].kind]);
}

function pause() {
  playing = false;
  clearTimeout(playTimer);
  drawPlayButton();
}

async function nextFrame() {
  if (!playing) return;
  let next = (shown + 1) % frames.length;
  let ready;
  if (isForecast(frames[next])) {
    forecast.load(frames[next].time);
    ready = await forecast.prepare(frames[next].time).catch(() => false);
    if (!playing) return;
    if (!ready && !forecast.loading) { // it isn't coming: back to the start, so the radar keeps playing
      next = 0;
      ready = true;
    }
  } else {
    ready = map.isSourceLoaded(frameId(frames[next].time)) || waits >= MAX_WAITS;
  }
  if (ready) {
    waits = 0;
    showFrame(next);
  } else {
    waits++;
    if (waits === 3 && isForecast(frames[next])) message(FORECAST_LOADING);
  }
  const rest = !waits && (shown === live || shown === frames.length - 1);
  clearTimeout(playTimer);
  playTimer = setTimeout(nextFrame, rest ? LAST_FRAME_MS : FRAME_MS[frames[shown].kind]);
}

function drawPlayButton() {
  $('mapPlay').textContent = playing ? '❚❚' : '▶';
  $('mapPlay').setAttribute('aria-label', playing ? 'Pause' : 'Play the radar and forecast');
}
