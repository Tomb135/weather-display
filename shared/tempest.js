// Reads the home Tempest station's latest reading from the Tempest (WeatherFlow) cloud.
//
// Shared by the laptop's local server (tools/tempest.mjs) and the Cloudflare Worker
// (worker/index.js). Each one supplies the station ID and token from its own private storage
// (.tempest.json on the laptop, Cloudflare secrets online). The token never reaches a browser:
// the page only ever sees these readings, already in the same shape as our NWS code (metric).

const num = (v) => (Number.isFinite(v) ? v : null);
const msToKmh = (v) => (Number.isFinite(v) ? v * 3.6 : null);
// ~0.5 mi: close enough for "N mi DIR of you", not precise enough to find the house.
const blur = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/** Latest Tempest reading, or throws with a plain-English reason. */
export async function fetchTempest(stationId, token) {
  if (!stationId || !token || String(token).startsWith('PASTE')) throw new Error('Tempest settings are incomplete.');
  const res = await fetch(`https://swd.weatherflow.com/swd/rest/observations/station/${encodeURIComponent(stationId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401 || res.status === 403) throw new Error('Tempest refused the access token.');
  if (!res.ok) throw new Error(`Tempest answered HTTP ${res.status}.`);
  const j = await res.json();
  const o = j.obs?.[0];
  if (!o) throw new Error('The Tempest station has no recent reading.');

  const lastStrike = num(o.lightning_strike_last_epoch);
  return {
    // Where it is, rounded: used only for "N mi DIR of you". The real name (a street) is left out.
    lat: blur(j.latitude),
    lon: blur(j.longitude),
    elevationM: num(j.elevation),
    time: new Date(o.timestamp * 1000).toISOString(),
    tempC: num(o.air_temperature),
    dewC: num(o.dew_point),
    feelsLikeC: num(o.feels_like),
    humidity: num(o.relative_humidity),
    windKmh: msToKmh(o.wind_avg),
    gustKmh: msToKmh(o.wind_gust),
    windDir: num(o.wind_direction),
    seaLevelMb: num(o.sea_level_pressure),
    pressureTrend: o.pressure_trend || null, // "rising" | "falling" | "steady"
    precip1hMm: num(o.precip_accum_last_1hr),
    precipTodayMm: num(o.precip_accum_local_day),
    precipYesterdayMm: num(o.precip_accum_local_yesterday),
    lightning1h: num(o.lightning_strike_count_last_1hr),
    lightning3h: num(o.lightning_strike_count_last_3hr),
    lastStrikeKm: num(o.lightning_strike_last_distance),
    lastStrikeTime: lastStrike ? new Date(lastStrike * 1000).toISOString() : null,
    uv: num(o.uv),
    solarWm2: num(o.solar_radiation),
  };
}
