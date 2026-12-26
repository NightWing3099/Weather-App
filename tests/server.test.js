import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { createApp } from '../server/app.js';
import { ApiError, createWeatherService, normalizeForecast } from '../server/weather-service.js';

function start(options) {
  const server = createApp(options);
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => ({ server, base: `http://127.0.0.1:${server.address().port}` }));
}

// Raw HTTP helper: fetch() transparently decodes bodies, but these tests need
// to inspect the wire bytes and response headers.
function rawRequest(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.end();
  });
}

function forecastPayload() {
  const dates = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 11, 25 + i)).toISOString().slice(0, 10));
  const hourly = { time: [], temperature_2m: [], weather_code: [], is_day: [] };
  for (const date of dates) {
    for (let hour = 0; hour < 24; hour++) {
      hourly.time.push(`${date}T${String(hour).padStart(2, '0')}:00`);
      hourly.temperature_2m.push(10 + hour * 0.1);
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

test('health endpoint responds', async () => {
  const { server, base } = await start();
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
  server.close();
});

test('serves the app shell with security headers and blocks private files', async () => {
  const { server, base } = await start();
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  const csp = home.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /connect-src 'self' https:\/\/api\.open-meteo\.com https:\/\/geocoding-api\.open-meteo\.com/);
  assert.match(await home.text(), /How’s the sky looking today\?/);
  for (const path of ['/server.js', '/package.json', '/assets/%2e%2e/server.js', '/nope.css', '/scripts/../../server.js', '/tests/weather.test.js']) {
    const blocked = await fetch(`${base}${path}`);
    assert.equal(blocked.status, 404, `expected 404 for ${path}`);
  }
  for (const path of ['/scripts/app.js', '/scripts/weather.js', '/scripts/open-meteo.js', '/styles.css', '/assets/images/logo.svg']) {
    const asset = await fetch(`${base}${path}`);
    assert.equal(asset.status, 200, `expected 200 for ${path}`);
  }
  server.close();
});

test('rejects unsupported methods', async () => {
  const { server, base } = await start();
  const response = await fetch(`${base}/api/health`, { method: 'POST' });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, HEAD');
  server.close();
});

test('location search validates input, normalizes places and caches', async () => {
  const payload = { results: [
    { id: 1, name: 'Berlin', latitude: 52.52, longitude: 13.41, country: 'Germany', admin1: 'Berlin' },
    { name: 'Bad', latitude: 999, longitude: 0 },
  ] };
  let calls = 0;
  const service = createWeatherService({ fetchImpl: async () => { calls++; return { ok: true, json: async () => payload }; } });
  const { server, base } = await start({ service });
  assert.equal((await fetch(`${base}/api/locations?q=a`)).status, 400);
  assert.equal((await fetch(`${base}/api/locations`)).status, 400);
  const ok = await fetch(`${base}/api/locations?q=berlin`);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { results: [{ id: 1, name: 'Berlin', country: 'Germany', region: 'Berlin', latitude: 52.52, longitude: 13.41 }] });
  assert.equal((await fetch(`${base}/api/locations?q=BERLIN`)).status, 200);
  assert.equal(calls, 1);
  server.close();
});
test('weather endpoint validates coordinates and normalizes the forecast', async () => {
  const service = createWeatherService({ fetchImpl: async () => ({ ok: true, json: async () => forecastPayload() }) });
  const { server, base } = await start({ service });
  for (const query of ['', 'latitude=abc&longitude=1', 'latitude=95&longitude=0', 'latitude=0&longitude=181']) {
    assert.equal((await fetch(`${base}/api/weather?${query}`)).status, 400, query);
  }
  const response = await fetch(`${base}/api/weather?latitude=52.52&longitude=13.41`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.timezone, 'Europe/Berlin');
  assert.equal(body.current.temperature, 20);
  assert.equal(body.current.isDay, 1);
  assert.equal(body.daily.length, 7);
  assert.equal(body.hourly.length, 168);
  assert.equal(body.hourly[0].time, '2026-12-25T00:00');
  server.close();
});

test('upstream failures become typed API errors', async () => {
  const failing = createWeatherService({ fetchImpl: async () => ({ ok: false, status: 500 }) });
  const { server, base } = await start({ service: failing });
  const response = await fetch(`${base}/api/weather?latitude=1&longitude=1`);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /temporarily unavailable/);
  server.close();

  const timeoutError = Object.assign(new Error('slow'), { name: 'TimeoutError' });
  const slow = createWeatherService({ fetchImpl: async () => { throw timeoutError; } });
  const second = await start({ service: slow });
  const timedOut = await fetch(`${second.base}/api/locations?q=berlin`);
  assert.equal(timedOut.status, 504);
  second.server.close();
});

test('timeouts are not retried so responses stay inside request budgets', async () => {
  let calls = 0;
  const service = createWeatherService({
    retryDelayMs: 1,
    fetchImpl: async () => {
      calls++;
      throw Object.assign(new Error('slow'), { name: 'TimeoutError' });
    },
  });
  await assert.rejects(service.forecast(1, 1), (error) => error instanceof ApiError && error.status === 504);
  assert.equal(calls, 1, 'a timed-out attempt must not be repeated');
});

test('provider errors, malformed payloads and network failures become 502s', async () => {
  const invalid = createWeatherService({ retryDelayMs: 1, fetchImpl: async () => ({ ok: true, json: async () => ({ error: true }) }) });
  await assert.rejects(invalid.search('berlin'), (error) => error.status === 502);
  const oddSearch = createWeatherService({ retryDelayMs: 1, fetchImpl: async () => ({ ok: true, json: async () => ({ results: 'nope' }) }) });
  await assert.rejects(oddSearch.search('berlin'), (error) => error.status === 502);
  const offline = createWeatherService({ retryDelayMs: 1, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(offline.forecast(1, 1), (error) => error.status === 502);
});

test('answers HEAD requests without a body', async () => {
  const { server, base } = await start();
  const page = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(page.status, 200);
  assert.ok(Number(page.headers.get('content-length')) > 0);
  assert.equal(await page.text(), '');
  const api = await fetch(`${base}/api/health`, { method: 'HEAD' });
  assert.equal(api.status, 200);
  assert.equal(await api.text(), '');
  server.close();
});

test('rejects malformed URLs, unknown API routes and encoded traversal', async () => {
  const { server, base } = await start();
  assert.equal((await fetch(`${base}/assets/%E0%A4%A.png`)).status, 400);
  const unknown = await fetch(`${base}/api/unknown`);
  assert.equal(unknown.status, 404);
  assert.match((await unknown.json()).error, /API endpoint not found/);
  for (const path of ['/assets/%00.png', '/assets/images%5c..%5c..%5cserver.js', '/assets/images/..%2f..%2fserver.js', '/assets/images/logo.svg/', '/styles.css/']) {
    assert.equal((await fetch(`${base}${path}`)).status, 404, `expected 404 for ${path}`);
  }
  server.close();
});

test('compresses assets and large payloads, and supports ETag revalidation', async () => {
  const service = createWeatherService({ fetchImpl: async () => ({ ok: true, json: async () => forecastPayload() }) });
  const { server, base } = await start({ service });
  const port = server.address().port;
  const cssFile = await readFile(new URL('../public/styles.css', import.meta.url));

  const identity = await rawRequest(port, '/styles.css');
  assert.equal(identity.status, 200);
  assert.equal(identity.headers['content-encoding'], undefined);
  assert.equal(Number(identity.headers['content-length']), cssFile.length);
  assert.deepEqual(identity.body, cssFile);

  const gzipResponse = await rawRequest(port, '/styles.css', { 'accept-encoding': 'gzip' });
  assert.equal(gzipResponse.headers['content-encoding'], 'gzip');
  assert.equal(gzipResponse.headers.vary, 'Accept-Encoding');
  assert.equal(Number(gzipResponse.headers['content-length']), gzipResponse.body.length);
  assert.ok(gzipResponse.body.length < cssFile.length, 'gzip body is smaller');
  assert.deepEqual(gunzipSync(gzipResponse.body), cssFile);

  const brotliResponse = await rawRequest(port, '/styles.css', { 'accept-encoding': 'gzip, br' });
  assert.equal(brotliResponse.headers['content-encoding'], 'br');
  assert.deepEqual(brotliDecompressSync(brotliResponse.body), cssFile);
  assert.notEqual(brotliResponse.headers.etag, gzipResponse.headers.etag, 'each encoding gets its own ETag');

  const notModified = await rawRequest(port, '/styles.css', { 'if-none-match': identity.headers.etag });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.body.length, 0);
  assert.equal(notModified.headers.etag, identity.headers.etag);

  const weather = await rawRequest(port, '/api/weather?latitude=52.52&longitude=13.41', { 'accept-encoding': 'gzip' });
  assert.equal(weather.status, 200);
  assert.equal(weather.headers['content-encoding'], 'gzip');
  assert.equal(weather.headers.vary, 'Accept-Encoding');
  assert.equal(JSON.parse(gunzipSync(weather.body)).timezone, 'Europe/Berlin');

  const health = await rawRequest(port, '/api/health', { 'accept-encoding': 'gzip' });
  assert.equal(health.headers['content-encoding'], undefined, 'tiny payloads stay uncompressed');
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });
  server.close();
});

test('normalizeForecast rejects incomplete payloads', () => {
  assert.throws(() => normalizeForecast({}), ApiError);
  assert.throws(() => normalizeForecast({ ...forecastPayload(), daily: undefined }), ApiError);
  const short = forecastPayload();
  short.daily.time = short.daily.time.slice(0, 6);
  short.daily.weather_code = short.daily.weather_code.slice(0, 6);
  assert.throws(() => normalizeForecast(short), ApiError);
  const normalized = normalizeForecast(forecastPayload());
  assert.equal(normalized.daily[0].high, 21);
  assert.equal(normalized.hourly[1].isDay, 0);
});

test('concurrent identical requests share one upstream call', async () => {
  let calls = 0;
  const service = createWeatherService({ fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ results: [] }) }; } });
  await Promise.all([service.search('berlin'), service.search('berlin')]);
  assert.equal(calls, 1);
});

test('rate limiting protects the API', async () => {
  const service = createWeatherService({ fetchImpl: async () => ({ ok: true, json: async () => ({ results: [] }) }) });
  const { server, base } = await start({ service, rateLimit: 2 });
  assert.equal((await fetch(`${base}/api/locations?q=aa`)).status, 200);
  assert.equal((await fetch(`${base}/api/locations?q=bb`)).status, 200);
  const limited = await fetch(`${base}/api/locations?q=cc`);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  server.close();
});
