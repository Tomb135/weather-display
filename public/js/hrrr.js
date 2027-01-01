// Gets the forecast pictures and turns them back into numbers.
//
// The forecast is HRRR, the Weather Service's detailed short-range model: a new run every hour,
// looking 18 hours ahead. Iowa State University turns each run into pictures of "what the radar
// would show", one per 15 minutes, free to use. In these pictures each pixel is a code, not
// just a color:
//    1-22  rain,  23-44  snow,  45-66  freezing rain,  67-88  sleet
// and within each group, every step up is 2.5 dBZ stronger (the unit radar uses), from 0 to 55.
// So we can read the real strength and type at every spot, and draw it our own way.

const SERVER = 'https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr';
export const GRID = { width: 3050, height: 1340, west: -126, north: 50, step: 0.02 }; // degrees
const LAST_MINUTE = 18 * 60;
const RETRY_MS = [800, 2000, 5000];
const TIMEOUT_MS = 12000; // the server has slow spells: asking again usually works better than waiting
const AT_ONCE = 4; // it's a university's server: don't ask for everything at the same moment

export const traffic = { bytes: 0 };

const fileUrl = (minute, kind) => `${SERVER}/refp_${String(minute).padStart(4, '0')}.${kind}`;

async function get(url, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { cache: 'no-cache', signal: AbortSignal.any?.([signal, AbortSignal.timeout(TIMEOUT_MS)]) ?? signal });
      if (!res.ok) throw new Error(`The forecast server answered HTTP ${res.status}.`);
      const data = await res.arrayBuffer();
      traffic.bytes += data.byteLength;
      return data;
    } catch (err) {
      if (signal.aborted || attempt >= RETRY_MS.length) throw err;
      await new Promise((r) => setTimeout(r, RETRY_MS[attempt]));
    }
  }
}

const readJson = async (minute, signal) => JSON.parse(new TextDecoder().decode(await get(fileUrl(minute, 'json'), signal)));

/** The newest complete run: its start time (UTC ms). The last picture is written last. */
export async function latestRun(signal) {
  return Date.parse((await readJson(LAST_MINUTE, signal)).model_init_utc);
}

/** The forecast minutes from now on: [{ minute, time }], stepMinutes apart, on the clock. */
export function framesFor(run, stepMinutes, now = Date.now()) {
  const list = [];
  for (let minute = 0; minute <= LAST_MINUTE; minute += stepMinutes) {
    const time = run + minute * 60000;
    if (time >= now - stepMinutes * 30000) list.push({ minute, time });
  }
  return list;
}

/**
 * One picture, still compressed (~200 KB). Files are overwritten by every new run, so its own time
 * stamp is checked too: a picture from another run would show the wrong hour.
 */
async function download(run, minute, signal) {
  const data = await get(fileUrl(minute, 'png'), signal);
  const made = Date.parse((await readJson(minute, signal)).model_init_utc);
  if (made !== run) throw Object.assign(new Error('A newer forecast is arriving.'), { newRun: true });
  return data;
}

/**
 * Downloads frames, a few at a time. Calls onFrame(frame, data) as each one arrives.
 * takeNext(queue) removes and returns the one to fetch next; normally that's simply the first.
 */
export async function downloadAll(run, frames, signal, onFrame, takeNext = (queue) => queue.shift()) {
  const queue = [...frames];
  const worker = async () => {
    for (let f = takeNext(queue); f && !signal.aborted; f = takeNext(queue)) onFrame(f, await download(run, f.minute, signal));
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
}

/**
 * Unpacks a PNG into its codes, one byte per pixel. Done by hand, because the browser's own image
 * loading only gives back colors, not the codes.
 */
export async function unpack(data) {
  const bytes = new Uint8Array(data);
  const view = new DataView(data);
  const parts = [];
  let palette;
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR' && (view.getUint32(at + 8) !== GRID.width || view.getUint32(at + 12) !== GRID.height
      || body[8] !== 8 || body[9] !== 3 || body[12] !== 0)) throw new Error('The forecast pictures changed their format.');
    if (type === 'PLTE') palette = body;
    if (type === 'IDAT') parts.push(body);
    at += 12 + size;
  }
  // Spot-check the color key: if Iowa State ever reorders it, stop rather than show rain as snow.
  const color = (i) => palette[i * 3] * 65536 + palette[i * 3 + 1] * 256 + palette[i * 3 + 2];
  if (!palette || color(17) !== 0xffe81a || color(25) !== 0x81c0d5 || color(47) !== 0xfedecf || color(69) !== 0xeeecf4) {
    throw new Error('The forecast pictures changed their color key.');
  }

  const raw = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  // PNG stores each row as differences from its neighbors; this adds them back up.
  const { width, height } = GRID;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const from = y * (width + 1);
    const to = y * width;
    const filter = raw[from];
    if (filter === 0) { out.set(raw.subarray(from + 1, from + 1 + width), to); continue; }
    for (let x = 0; x < width; x++) {
      const left = x ? out[to + x - 1] : 0;
      const up = y ? out[to + x - width] : 0;
      const corner = x && y ? out[to + x - width - 1] : 0;
      let guess;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else {
        const p = left + up - corner;
        const a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[to + x] = raw[from + 1 + x] + guess;
    }
  }
  return out;
}
