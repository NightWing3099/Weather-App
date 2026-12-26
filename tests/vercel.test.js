// The Vercel Functions in api/ wrap their own paths, so the wrapper can be tested
// with a normal node:http server: each test checks that the pinned endpoint path
// and the incoming query string are what the shared router ends up seeing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createVercelFunction } from '../server/vercel.js';
import { createWeatherService } from '../server/weather-service.js';

function start(pathname, options) {
  const server = createServer(createVercelFunction(pathname, options));
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => ({ server, base: `http://127.0.0.1:${server.address().port}` }));
}

function forecastPayload() {
  const dates = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 11, 25 + i)).toISOString().slice(0, 10));
  const hourly = { time: [], temperature_2m: [], weather_code: [], is_day: [] };
  for (const date of dates) {
    for (let hour = 0; hour < 24; hour++) {
      hourly.time.push(`${date}T${String(hour).padStart(2, '0')}:00`);
      hourly.temperature_2m.push(20);
      hourly.weather_code.push(3);
      hourly.is_day.push(hour >= 6 && hour < 18 ? 1 : 0);
    }
  }
  return {
    timezone: 'Europe/Berlin',
    current: { time: `${dates[0]}T14:00`, temperature_2m: 20, relative_humidity_2m: 46, apparent_temperature: 18, precipitation: 0, weather_code: 0, wind_speed_10m: 14, is_day: 1 },
    daily: { time: dates, weather_code: dates.map(() => 3), temperature_2m_max: dates.map(() => 21), temperature_2m_min: dates.map(() => 12) },
    hourly,
  };
}

test('health function answers with the shared JSON contract and security headers', async () => {
  const { server, base } = await start('/api/health');
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self' https:\/\/api\.open-meteo\.com/);
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  const head = await fetch(`${base}/api/health`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  server.close();
});

test('the endpoint path is pinned regardless of the URL shape the platform passes in', async () => {
  const { server, base } = await start('/api/health');
  // Mirrors a rewrite destination such as /api/index or a trailing extension.
  const throughRewrite = await fetch(`${base}/api/index.js?probe=1`);
  assert.equal(throughRewrite.status, 200);
  assert.deepEqual(await throughRewrite.json(), { status: 'ok' });
  server.close();
});

test('weather function forwards the query string to the shared router', async () => {
  const service = createWeatherService({ fetchImpl: async () => ({ ok: true, json: async () => forecastPayload() }) });
  const { server, base } = await start('/api/weather', { service });
  const invalid = await fetch(`${base}/api/index?latitude=95&longitude=0`);
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /latitude/i);
  const response = await fetch(`${base}/api/index?latitude=52.52&longitude=13.41`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.timezone, 'Europe/Berlin');
  assert.equal(body.current.temperature, 20);
  assert.equal(body.daily.length, 7);
  server.close();
});

test('locations function validates input and rejects unsupported methods', async () => {
  const service = createWeatherService({ fetchImpl: async () => ({ ok: true, json: async () => ({ results: [] }) }) });
  const { server, base } = await start('/api/locations', { service });
  assert.equal((await fetch(`${base}/api/locations?q=a`)).status, 400);
  const post = await fetch(`${base}/api/locations?q=berlin`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  server.close();
});

test('an unknown pinned endpoint returns the shared JSON 404', async () => {
  const { server, base } = await start('/api/unknown');
  const response = await fetch(`${base}/api/unknown`);
  assert.equal(response.status, 404);
  assert.match((await response.json()).error, /API endpoint not found/);
  server.close();
});
