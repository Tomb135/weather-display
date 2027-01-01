// The trial page: a forecast map on its own, to try out before it joins the real radar map.
//   hrrr.js   gets the forecast and turns it into numbers
//   layer.js  draws it
//   trial.js  (this file) the slider, the buttons and the loop

import * as maplibre from '../vendor/maplibre/maplibre-gl.mjs';
import { watchPosition } from '../js/gps.js';
import { latestRun, framesFor, downloadAll, unpack, traffic } from './hrrr.js';
import { forecastLayer, COLORS } from './layer.js';

const FRAME_MS = { 60: 600, 15: 220 }; // how long each picture shows while playing
const LAST_FRAME_MS = 1500;
const CHECK_MS = 5 * 60 * 1000; // look for a newer run

const $ = (id) => document.getElementById(id);
const layer = forecastLayer();

let map;
let run = null;
let frames = []; // { minute, time, data? }
let shown = 0;
let step = 60;
let playing = false;
let timer = null;
let loading = null; // AbortController of the download in progress
let here = null;
let marker = null;
let unpackMs = 0;

// ---------- Getting the forecast ----------

async function load() {
  loading?.abort();
  const mine = loading = new AbortController();
  try {
    const newest = await latestRun(mine.signal);
    const was = frames[shown]?.time;
    if (newest !== run) { layer.clear(); frames = []; run = newest; }
    const kept = new Map(frames.map((f) => [f.minute, f]));
    frames = framesFor(run, step).map((f) => kept.get(f.minute) ?? f);
    if (!frames.length) throw new Error('The newest forecast is out of date.');
    $('time').max = String(frames.length - 1);
    const same = frames.findIndex((f) => f.time >= was);
    show(same < 0 ? 0 : same);
    await downloadAll(run, frames.filter((f) => !f.data), mine.signal, (frame, data) => {
      frame.data = data;
      if (frame === frames[shown]) show(shown);
      drawInfo();
    });
    message('');
  } catch (err) {
    if (mine.signal.aborted) return;
    if (err.newRun) { setTimeout(load, 60000); return; } // files are being replaced: give it a minute
    message(`The forecast isn’t loading right now. ${err.message}`);
  } finally {
    if (loading === mine) loading = null;
  }
}

/** Gets one picture ready to draw. True when it is. */
const unpacking = new Map();
async function prepare(frame) {
  const key = `${run}-${frame.minute}`;
  if (layer.has(key)) return true;
  if (!frame.data) return false;
  if (!unpacking.has(key)) {
    const forRun = run;
    unpacking.set(key, (async () => {
      const start = performance.now();
      const codes = await unpack(frame.data);
      unpackMs = performance.now() - start;
      if (forRun === run) layer.setCodes(key, codes);
    })().finally(() => unpacking.delete(key)));
  }
  await unpacking.get(key);
  return layer.has(key);
}

// ---------- Showing it ----------

async function show(index) {
  shown = Math.max(0, Math.min(index, frames.length - 1));
  const frame = frames[shown];
  if (!frame) return;
  $('time').value = String(shown);
  $('play').disabled = false;
  drawInfo();
  try {
    const ready = await prepare(frame);
    if (frame !== frames[shown]) return; // the slider moved on
    layer.show(ready ? `${run}-${frame.minute}` : null); // never leave another hour's picture up
    message(ready ? '' : 'Loading forecast…');
  } catch (err) {
    layer.show(null);
    message(err.message);
  }
  drawInfo();
}

function drawInfo() {
  const frame = frames[shown];
  if (!frame) return;
  const clock = (time, options) => new Intl.DateTimeFormat('en-US', options).format(time);
  $('clock').textContent = clock(frame.time, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const min = Math.round((frame.time - Date.now()) / 60000);
  $('ahead').textContent = Math.abs(min) < 8 ? 'now' : min < 0 ? `${-min} min ago` : min < 60 ? `in ${min} min` : `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  $('run').textContent = `HRRR model run of ${clock(run, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}, via Iowa State University.`;
  const have = frames.filter((f) => f.data).length;
  $('stats').textContent = `${have} of ${frames.length} pictures · ${(traffic.bytes / 1e6).toFixed(1)} MB · unpacking ${Math.round(unpackMs)} ms`;
}

function message(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

// ---------- The loop ----------

function play() {
  playing = true;
  $('play').textContent = '❚❚';
  if (shown === frames.length - 1) show(0);
  next();
}
function pause() {
  playing = false;
  clearTimeout(timer);
  $('play').textContent = '▶';
}
function next() {
  clearTimeout(timer);
  const wait = shown === frames.length - 1 ? LAST_FRAME_MS : FRAME_MS[step];
  const index = (shown + 1) % frames.length;
  const ready = prepare(frames[index]).catch(() => false); // get the next one ready while this one shows
  timer = setTimeout(async () => {
    const ok = await ready;
    if (!playing) return;
    if (ok) await show(index);
    if (playing) next();
  }, wait);
}

// ---------- Start ----------

function goHere(smooth) {
  if (here) map[smooth ? 'easeTo' : 'jumpTo']({ center: [here.lon, here.lat], zoom: 6.5 });
}

$('legend').replaceChildren(...COLORS.map(({ name, stops }) => {
  const item = document.createElement('span');
  const bar = document.createElement('i');
  const from = stops[0][0], to = stops.at(-1)[0];
  bar.style.background = `linear-gradient(to right, ${stops.map(([d, c]) => `${c} ${Math.round(((d - from) / (to - from)) * 100)}%`).join(', ')})`;
  item.append(bar, name);
  return item;
}));
$('play').addEventListener('click', () => (playing ? pause() : play()));
$('time').addEventListener('input', (e) => { pause(); show(Number(e.target.value)); });
$('hereBtn').addEventListener('click', () => goHere(true));
$('usaBtn').addEventListener('click', () => map.fitBounds([[-125, 24.5], [-66.5, 49.5]]));
$('smoothBtn').addEventListener('click', () => {
  layer.smooth = !layer.smooth;
  $('smoothBtn').textContent = layer.smooth ? 'Smooth' : 'Raw squares';
  map.triggerRepaint();
});
$('stepBtn').addEventListener('click', () => {
  step = step === 60 ? 15 : 60;
  $('stepBtn').textContent = step === 60 ? 'Every hour' : 'Every 15 min';
  load();
});

map = new maplibre.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/positron',
  center: [-98.5, 39.5], zoom: 3.5, minZoom: 3, maxZoom: 12,
  dragRotate: false, pitchWithRotate: false, attributionControl: false,
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibre.NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new maplibre.AttributionControl({ compact: true }), 'top-left');
map.once('load', () => {
  // under the town names and borders, so they stay readable
  map.addLayer(layer, map.getStyle().layers.find((l) => l.type === 'symbol')?.id);
  message('Loading forecast…');
  load();
  setInterval(() => { if (!document.hidden && !loading) load(); }, CHECK_MS);
});
watchPosition((fix) => {
  const first = !here;
  here = fix;
  marker ??= Object.assign(document.createElement('div'), { className: 'map-gps', title: 'You are here' });
  if (marker instanceof HTMLElement) marker = new maplibre.Marker({ element: marker }).setLngLat([fix.lon, fix.lat]).addTo(map);
  else marker.setLngLat([fix.lon, fix.lat]);
  if (first) goHere(false);
}, () => {});
