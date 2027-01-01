// The Map screen: live radar on a street-style map, with a loop of the past hour.
//
// Three pieces:
//   1. MapLibre (public/vendor/maplibre): draws the map and handles panning and zooming. It's big
//      (~1 MB), so it's only loaded the first time the Map screen is opened.
//   2. OpenFreeMap: the base map (land, roads, town names). Free, no key.
//   3. Radar pictures from the National Weather Service: all radars combined into one picture of the
//      country every ~2 minutes (MRMS), with false echoes like birds and hills filtered out.
//
// The loop works like a flip book: every time step is its own see-through layer on the map. All
// are invisible except one, and "playing" just changes which one you see.

const STYLE_URL = { light: 'https://tiles.openfreemap.org/styles/positron', dark: 'https://tiles.openfreemap.org/styles/dark' };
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
const FRAME_MS = 350; // how long each picture shows while playing
const LAST_FRAME_MS = 1500; // pause on the newest one
const RETRY_MS = [700, 1500, 3000]; // waits between tries when a picture fails
const MAX_WAITS = 12; // wait this many turns for a slow picture, then skip it

const $ = (id) => document.getElementById(id);
const darkMode = window.matchMedia('(prefers-color-scheme: dark)');
// Older tablets (little memory) get a picture every 10 minutes instead of 5: half the work.
const frameGapMs = (navigator.deviceMemory || 8) <= 2 ? 2 * STEP_MS : STEP_MS;

let maplibre = null; // the library, once loaded
let map = null;
let opening = null; // the load in progress, so opening twice doesn't make two maps
let visible = false;
let frames = []; // UTC times (ms), oldest first
let shown = 0; // index into frames
let playing = false;
let playTimer = null;
let waits = 0;
let view = { place: null, gps: null, timeZone: undefined }; // what app.js last told us
let centeredOn = null; // the place the map was last moved to
let following = true; // keep up with My location while driving, until the map is dragged by hand
let placeMarker = null;
let gpsMarker = null;

// ---------- Called by app.js ----------

export function initMap() {
  $('mapPlay').addEventListener('click', () => (playing ? pause() : play()));
  $('mapTime').addEventListener('input', (e) => { pause(); showFrame(Number(e.target.value)); });
  $('mapCenter').addEventListener('click', () => center(true));
  // Switching between light and dark needs the other base map: start over with a fresh map.
  darkMode.addEventListener('change', () => { closeMap(); if (visible) showMap(); });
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
    style: darkMode.matches ? STYLE_URL.dark : STYLE_URL.light,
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
  centeredOn = startPlace; // if a place turned up while loading, drawPlaces() moves there
  message('');
}

function closeMap() {
  pause();
  map?.remove();
  map = placeMarker = gpsMarker = centeredOn = null;
  frames = [];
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
  let times = [];
  try {
    times = await availableTimes();
  } catch { /* reported below */ }
  if (map !== forMap || !visible) return; // the map was closed meanwhile
  if (!times.length) { message(RADAR_DOWN); return; }
  if ($('mapMessage').textContent === RADAR_DOWN) message('');
  const wanted = pickFrames(times);
  if (wanted.at(-1) === frames.at(-1)) return;
  const wasNewest = shown >= frames.length - 1;
  const oldTime = frames[shown];
  for (const time of frames) if (!wanted.includes(time)) removeFrame(time);
  frames = wanted;
  if (playing) frames.forEach(addFrame);
  $('mapTime').max = String(frames.length - 1);
  // Stay on the newest picture, or on the one being looked at if it's still in the loop.
  const same = frames.indexOf(oldTime);
  showFrame(!playing && (wasNewest || same < 0) ? frames.length - 1 : Math.max(same, 0));
}

function addFrame(time) {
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
  }, firstLabelLayer()); // under the town names, so they stay readable
}

function removeFrame(time) {
  const id = frameId(time);
  if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(id)) map.removeSource(id);
}

const firstLabelLayer = () => map.getStyle().layers.find((l) => l.type === 'symbol')?.id;

function showFrame(index) {
  if (!map || !frames.length) return;
  shown = Math.max(0, Math.min(index, frames.length - 1));
  addFrame(frames[shown]);
  frames.forEach((time, i) => {
    const id = frameId(time);
    if (!map.getLayer(id)) return;
    map.setPaintProperty(id, 'raster-opacity', i === shown ? RADAR_OPACITY : 0);
    // While paused, switch the other pictures off completely: moving the map then loads just one.
    map.setLayoutProperty(id, 'visibility', playing || i === shown ? 'visible' : 'none');
  });
  $('mapTime').value = String(shown);
  drawTime();
}

function drawTime() {
  const time = frames[shown];
  if (!time) return;
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: view.timeZone }).format(time);
  const ago = `${Math.round((Date.now() - time) / 60000)} min ago`;
  $('mapClock').textContent = clock;
  $('mapAgo').textContent = shown === frames.length - 1 ? `Latest · ${ago}` : ago;
  $('mapTime').setAttribute('aria-valuetext', `${clock}, ${ago}`);
}

// ---------- The loop ----------

function play() {
  if (!map || !frames.length) return;
  playing = true;
  waits = 0;
  frames.forEach(addFrame); // the older pictures are only fetched once you press play
  drawPlayButton();
  showFrame(shown); // turns all the pictures on, so they start loading
  playTimer = setTimeout(nextFrame, FRAME_MS);
}

function pause() {
  playing = false;
  clearTimeout(playTimer);
  drawPlayButton();
}

function nextFrame() {
  if (!playing) return;
  const next = (shown + 1) % frames.length;
  if (map.isSourceLoaded(frameId(frames[next])) || ++waits > MAX_WAITS) {
    waits = 0;
    showFrame(next);
  }
  playTimer = setTimeout(nextFrame, shown === frames.length - 1 && !waits ? LAST_FRAME_MS : FRAME_MS);
}

function drawPlayButton() {
  $('mapPlay').textContent = playing ? '❚❚' : '▶';
  $('mapPlay').setAttribute('aria-label', playing ? 'Pause' : 'Play the past hour');
}
