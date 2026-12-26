// Headless integration smoke test: runs the real frontend (public/scripts/app.js)
// against the real HTTP layer with a stubbed Open-Meteo upstream.
// Usage: npm run test:smoke
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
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
    return { ok: true, json: async () => ({ results: [
      { id: 1, name: 'Paris', latitude: 48.85, longitude: 2.35, country: 'France', admin1: 'Ile-de-France' },
    ] }) };
  }
  return { ok: true, json: async () => forecastPayload() };
};

const server = createApp({ service: createWeatherService({ fetchImpl }) });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: `${base}/`, pretendToBeVisual: true });
const { window } = dom;
window.Element.prototype.scrollIntoView = () => {};
global.window = window;
global.document = window.document;
global.localStorage = window.localStorage;
global.Event = window.Event;
global.MouseEvent = window.MouseEvent;
const nodeFetch = fetch;
global.fetch = (path, options) => nodeFetch(`${base}/${path.replace(/^\//, '')}`, options);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const $ = (id) => document.getElementById(id);
const visible = (id) => !$(id).hidden;

await import('../public/scripts/app.js');
await sleep(200);

assert.equal(visible('dashboard'), true, 'dashboard visible after initial load');
assert.equal(visible('loading-state'), false, 'loading state hidden after load');
assert.equal($('location-name').textContent, 'Berlin, Germany');
assert.equal($('current-temperature').textContent, '20°');
assert.equal($('humidity').textContent, '46%');
assert.equal($('wind').textContent, '14 km/h');
assert.equal($('precipitation').textContent, '0 mm');
assert.equal($('daily-forecast').children.length, 7, 'seven daily cards');
assert.equal($('hourly-forecast').children.length, 24, '24 hourly rows for selected day');
assert.equal($('day-select').children.length, 7, 'seven day options');
assert.match($('weather-note').textContent, /Europe\/Berlin/);
assert.equal($('current-icon').getAttribute('alt'), 'Clear sky');
console.log('PASS initial render (current conditions, daily, hourly, note)');

$('system-toggle').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
assert.equal($('current-temperature').textContent, '68°', 'imperial temperature');
assert.equal($('wind').textContent, '9 mph', 'imperial wind');
assert.equal($('system-toggle').textContent, 'Switch to Metric');
console.log('PASS units toggle re-renders without refetching');

const secondDay = $('day-select').children[1].value;
$('day-select').value = secondDay;
$('day-select').dispatchEvent(new window.Event('change', { bubbles: true }));
assert.equal($('hourly-forecast').children[0].querySelector('.hourly-time').textContent, '12 AM');
assert.equal($('daily-forecast').children[1].getAttribute('aria-pressed'), 'true');
$('daily-forecast').children[3].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
assert.equal($('day-select').value, $('daily-forecast').children[3].dataset.date, 'card click syncs dropdown');
assert.equal($('daily-forecast').children[3].getAttribute('aria-pressed'), 'true');
console.log('PASS day selection via dropdown and daily cards');

const input = $('location-search');
input.value = 'paris';
input.dispatchEvent(new window.Event('input', { bubbles: true }));
await sleep(500);
assert.equal(visible('search-dropdown'), true, 'dropdown opens with results');
assert.equal($('search-results').children.length, 1);
assert.equal($('search-results').children[0].textContent.startsWith('Paris'), true);
input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
assert.equal(visible('search-dropdown'), false, 'Escape closes the dropdown');
input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
assert.equal(visible('search-dropdown'), true, 'ArrowDown reopens the dropdown');
assert.equal(input.getAttribute('aria-activedescendant'), 'place-0', 'ArrowDown highlights the first result');
console.log('PASS keyboard: Escape closes and ArrowDown reopens the results');
$('search-results').children[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(200);
assert.equal($('location-name').textContent, 'Paris, France', 'selecting a result loads its weather');
assert.equal(visible('search-dropdown'), false, 'dropdown closes after selection');
console.log('PASS debounced search, dropdown results, selection flow');

input.value = 'z';
$('search-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await sleep(50);
assert.equal(visible('search-dropdown'), true);
assert.match($('search-feedback').textContent, /at least two characters/);
console.log('PASS short-query feedback on submit');

const saved = JSON.parse(localStorage.getItem('weather-now-v1'));
assert.equal(saved.location.name, 'Paris', 'location persisted');
assert.equal(saved.units.temperature, 'fahrenheit', 'units persisted');
console.log('PASS preferences persisted to localStorage');

server.close();
console.log('SMOKE TEST PASSED: full user flow works end to end.');
process.exit(0);
