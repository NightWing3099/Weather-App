// Real-browser verification with Playwright/Chromium: loads the served app,
// exercises search, selection, units and day switching, and fails on any
// console error, page error, or failed request. Usage: npm run test:browser
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createApp } from '../server/app.js';
import { createWeatherService } from '../server/weather-service.js';

function forecastPayload() {
  const dates = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 11, 25 + i)).toISOString().slice(0, 10));
  const hourly = { time: [], temperature_2m: [], weather_code: [], is_day: [] };
  for (const date of dates) {
    for (let hour = 0; hour < 24; hour++) {
      hourly.time.push(`${date}T${String(hour).padStart(2, '0')}:00`);
      hourly.temperature_2m.push(20);
      hourly.weather_code.push(hour % 5 === 0 ? 0 : 61);
      hourly.is_day.push(hour >= 6 && hour < 18 ? 1 : 0);
    }
  }
  return {
    timezone: 'Europe/Berlin',
    current: { time: `${dates[0]}T14:00`, temperature_2m: 20, relative_humidity_2m: 46, apparent_temperature: 18, precipitation: 0, weather_code: 0, wind_speed_10m: 14, is_day: 1 },
    daily: { time: dates, weather_code: [0, 61, 3, 2, 95, 71, 45], temperature_2m_max: dates.map(() => 21), temperature_2m_min: dates.map(() => 12) },
    hourly,
  };
}

const fetchImpl = async (url) => {
  const target = new URL(url);
  if (target.hostname === 'geocoding-api.open-meteo.com') {
    const name = target.searchParams.get('name') || 'place';
    const pretty = name.charAt(0).toUpperCase() + name.slice(1);
    return { ok: true, json: async () => ({ results: [
      { id: 1, name: pretty, latitude: 48.85, longitude: 2.35, country: 'France', admin1: 'Ile-de-France' },
    ] }) };
  }
  return { ok: true, json: async () => forecastPayload() };
};

const server = createApp({ service: createWeatherService({ fetchImpl }) });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
const problems = [];
page.on('console', (message) => { if (message.type() === 'error') problems.push(`console.error: ${message.text()}`); });
page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
page.on('requestfailed', (request) => problems.push(`requestfailed: ${request.url()} (${request.failure()?.errorText})`));

await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#dashboard:not([hidden])', { timeout: 8000 });
assert.equal(await page.textContent('#location-name'), 'Berlin, Germany');
assert.equal(await page.textContent('#current-temperature'), '20°');
assert.equal(await page.locator('#daily-forecast .daily-card').count(), 7);
assert.equal(await page.locator('#hourly-forecast .hourly-item').count(), 24);
const topHour = await page.evaluate(() => {
  const list = document.getElementById('hourly-forecast');
  const top = list.getBoundingClientRect().top;
  const first = [...list.children].find((item) => item.getBoundingClientRect().bottom > top + 2);
  return first?.dataset.time;
});
assert.equal(topHour, '2026-12-25T14:00', 'hourly list scrolls to the current hour');
console.log('PASS initial dashboard renders in real browser');

await page.fill('#location-search', 'paris');
await page.waitForSelector('#search-dropdown:not([hidden])', { timeout: 8000 });
await page.waitForSelector('#search-results li', { timeout: 8000 });
await page.click('#search-results li >> nth=0');
await page.waitForSelector('#dashboard:not([hidden])');
assert.equal(await page.textContent('#location-name'), 'Paris, France');
console.log('PASS search dropdown + result selection loads the new city');

await page.click('#units-menu summary');
await page.click('#system-toggle');
assert.equal(await page.textContent('#current-temperature'), '68°');
console.log('PASS units toggle re-renders in real browser');

await page.selectOption('#day-select', { index: 1 });
assert.equal(await page.textContent('#hourly-forecast .hourly-time >> nth=0'), '12 AM');
assert.equal(await page.getAttribute('#daily-forecast .daily-card >> nth=1', 'aria-pressed'), 'true');
console.log('PASS day selector updates hourly list in real browser');

// The Search button / Enter submits the best open result instead of reloading the list.
await page.fill('#location-search', 'lyon');
await page.waitForSelector('#search-results li', { timeout: 8000 });
await page.click('#search-form .search-submit');
await page.waitForFunction(() => document.getElementById('location-name').textContent === 'Lyon, France', null, { timeout: 8000 });
assert.equal(await page.isHidden('#search-dropdown'), true, 'dropdown closes after submitting the first result');
console.log('PASS Search button loads the first result when none is highlighted');

// Returning to today (including re-clicking the already selected card) lands on the current hour.
const visibleHour = () => page.evaluate(() => {
  const list = document.getElementById('hourly-forecast');
  const top = list.getBoundingClientRect().top;
  const first = [...list.children].find((item) => item.getBoundingClientRect().bottom > top + 2);
  return first?.dataset.time;
});
const scrollHoursToBottom = () => page.evaluate(() => {
  const list = document.getElementById('hourly-forecast');
  list.scrollTop = list.scrollHeight;
});
await scrollHoursToBottom();
await page.selectOption('#day-select', { index: 1 });
await page.click('#daily-forecast .daily-card >> nth=0');
assert.equal(await visibleHour(), '2026-12-25T14:00', 'returning from another day scrolls to the current hour');
await scrollHoursToBottom();
await page.click('#daily-forecast .daily-card >> nth=0');
assert.equal(await visibleHour(), '2026-12-25T14:00', 're-clicking today keeps the current hour in view');
console.log('PASS hourly list keeps the current hour after scrolling and re-selecting today');

await page.setViewportSize({ width: 375, height: 800 });
await page.waitForTimeout(250);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
assert.ok(overflow <= 1, `horizontal overflow of ${overflow}px at 375px width`);
console.log('PASS no horizontal overflow at 375px mobile width');

// Direct Open-Meteo fallback: when the page is hosted without the Node backend
// (static hosting, preview servers) or the backend cannot reach the provider,
// the browser must still load forecasts and search results on its own.
const fallbackPage = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
fallbackPage.on('console', (message) => {
  if (message.type() !== 'error') return;
  // The /api/* failures are simulated on purpose; anything else is a real problem.
  if ((message.location().url || '').includes('/api/')) return;
  problems.push(`console.error: ${message.text()}`);
});
fallbackPage.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
fallbackPage.on('requestfailed', (request) => {
  if (request.url().includes('/api/')) return;
  problems.push(`requestfailed: ${request.url()} (${request.failure()?.errorText})`);
});
await fallbackPage.route('**/api/weather*', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found.' }) }));
await fallbackPage.route('**/api/locations*', (route) => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'The weather provider is temporarily unavailable. Please try again.' }) }));
await fallbackPage.route('https://api.open-meteo.com/**', (route) => route.fulfill({ json: forecastPayload() }));
await fallbackPage.route('https://geocoding-api.open-meteo.com/**', (route) => route.fulfill({ json: { results: [
  { id: 1, name: 'Paris', latitude: 48.85, longitude: 2.35, country: 'France', admin1: 'Ile-de-France' },
] } }));
await fallbackPage.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
await fallbackPage.waitForSelector('#dashboard:not([hidden])', { timeout: 8000 });
assert.equal(await fallbackPage.textContent('#location-name'), 'Berlin, Germany');
assert.equal(await fallbackPage.textContent('#current-temperature'), '20°');
console.log('PASS direct Open-Meteo fallback loads the dashboard without the backend');
await fallbackPage.fill('#location-search', 'paris');
await fallbackPage.waitForSelector('#search-results li', { timeout: 8000 });
await fallbackPage.click('#search-results li >> nth=0');
await fallbackPage.waitForFunction(() => document.getElementById('location-name').textContent === 'Paris, France', null, { timeout: 8000 });
console.log('PASS direct Open-Meteo fallback still searches and loads the new city');
await fallbackPage.close();

// Failed loads move keyboard focus to the error heading, and retry gives focus a stable home.
const errorPage = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
errorPage.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
let forecastDown = true;
await errorPage.route('**/api/weather*', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The weather provider is temporarily unavailable. Please try again.' }) }));
await errorPage.route('https://api.open-meteo.com/**', (route) => forecastDown
  ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
  : route.fulfill({ json: forecastPayload() }));
await errorPage.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
await errorPage.waitForSelector('#error-state:not([hidden])', { timeout: 8000 });
assert.equal(await errorPage.evaluate(() => document.activeElement?.id), 'error-title', 'error screen moves focus to its heading');
forecastDown = false;
await errorPage.click('#retry-button');
await errorPage.waitForSelector('#dashboard:not([hidden])', { timeout: 8000 });
assert.equal(await errorPage.evaluate(() => document.activeElement?.id), 'main', 'retry parks focus on main while loading');
console.log('PASS error state and retry manage keyboard focus');
await errorPage.close();

await browser.close();
server.close();
if (problems.length) {
  console.log('PAGE PROBLEMS DETECTED:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('BROWSER CHECK PASSED: zero console errors, page errors, or failed requests.');
process.exit(0);
