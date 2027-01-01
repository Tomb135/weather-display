// The forecast half of the Map screen's slider: knows which hours there are, fetches their pictures
// when they're needed, and hands them to the drawing layer.
//   hrrr.js            gets the pictures and turns them into numbers
//   forecast-layer.js  draws them
//
// Opening the map only asks for the model's time stamp (a few bytes). The pictures themselves
// (~3.5 MB for all the hours) are fetched once you press play or slide past "now".

import { latestRun, framesFor, downloadAll, unpack } from './hrrr.js';
import { forecastLayer } from './forecast-layer.js';

const STEP_MINUTES = 60;
const CHECK_MS = 5 * 60 * 1000; // look for a newer model run this often
const PAUSE_MS = 30 * 1000; // after trouble, leave the server alone for a bit

/** onPicture(time) is called each time a picture arrives, onTrouble() when they stop coming. */
export function createForecast({ onPicture, onTrouble }) {
  const layer = forecastLayer();
  const unpacking = new Map(); // picture key → the work in progress
  let run = null; // when the model run started (UTC ms)
  let pictures = new Map(); // forecast minute → PNG, still compressed
  let checkedAt = 0;
  let loading = null; // AbortController of the download in progress
  let wanted = 0; // the hour being looked at: its picture is fetched first
  let pausedUntil = 0;

  const key = (time) => `${run}-${time}`;
  const minuteOf = (time) => (time - run) / 60000;

  const forecast = {
    layer,
    asked: false, // has the server answered (or failed to) at least once?
    failed: false, // did the last download go wrong?
    get loading() { return Boolean(loading); },

    /** The hours from now on (UTC ms). Empty when there's no usable forecast. */
    hours: () => (run ? framesFor(run, STEP_MINUTES).map((f) => f.time).filter((t) => t > Date.now()) : []),

    /** Looks for a newer run, if it's time to. Never throws: without a forecast there's still radar. */
    async check() {
      if (Date.now() - checkedAt < CHECK_MS) return;
      checkedAt = Date.now();
      try {
        const newest = await latestRun(AbortSignal.timeout?.(20000) ?? new AbortController().signal);
        if (newest === run) return;
        forecast.stop();
        layer.clear();
        pictures = new Map();
        run = newest;
        pausedUntil = 0;
        forecast.failed = false;
      } catch {
        checkedAt = 0; // try again at the next refresh, a minute from now
      } finally {
        forecast.asked = true;
      }
    },

    /** Fetches the pictures that are still missing, this hour's first. Safe to call often. */
    async load(time = 0) {
      wanted = time;
      const missing = forecast.hours().map((time) => ({ time, minute: minuteOf(time) })).filter((f) => !pictures.has(f.minute));
      if (loading || !missing.length || Date.now() < pausedUntil) return;
      const mine = loading = new AbortController();
      forecast.failed = false;
      try {
        await downloadAll(run, missing, mine.signal, (frame, data) => {
          if (mine.signal.aborted) return;
          pictures.set(frame.minute, data);
          onPicture(frame.time);
        }, (queue) => queue.splice(Math.max(0, queue.findIndex((f) => f.time >= wanted)), 1)[0]);
      } catch (err) {
        if (mine.signal.aborted) return; // stopped on purpose
        mine.abort(); // the other downloads too
        if (err.newRun) checkedAt = 0; // a newer run is arriving: ask for it at the next refresh
        forecast.failed = true;
        pausedUntil = Date.now() + PAUSE_MS;
      } finally {
        if (loading === mine) loading = null;
      }
      if (forecast.failed) onTrouble();
    },

    stop() { loading?.abort(); loading = null; },

    /** Gets one hour ready to draw. True if it is, false if its picture isn't here yet. */
    async prepare(time) {
      const k = key(time);
      if (layer.has(k)) return true;
      const picture = pictures.get(minuteOf(time));
      if (!picture) return false;
      if (!unpacking.has(k)) {
        unpacking.set(k, unpack(picture)
          .then((codes) => { if (k === key(time)) layer.setCodes(k, codes); })
          .finally(() => unpacking.delete(k)));
      }
      await unpacking.get(k);
      return layer.has(k);
    },

    /** Draws this hour; null draws nothing. */
    show(time) { layer.show(time === null ? null : key(time)); },
  };
  return forecast;
}
