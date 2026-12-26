import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OpenMeteoError, buildForecastUrl, buildSearchUrl, normalizeForecast, normalizePlaces,
  fetchForecast, fetchSearch,
} from '../public/scripts/open-meteo.js';
import { createWeatherService, normalizeForecast as normalizeServerForecast } from '../server/weather-service.js';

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

test('browser fallback builds the same upstream URLs as the backend', async () => {
  const requested = [];
  const service = createWeatherService({
    fetchImpl: async (url) => {
      requested.push(String(url));
      return { ok: true, json: async () => (String(url).includes('geocoding') ? { results: [] } : forecastPayload()) };
    },
  });
  await service.search('berlin');
  await service.forecast(52.52, 13.41);
  assert.equal(String(buildSearchUrl('berlin')), requested[0]);
  assert.equal(String(buildForecastUrl(52.52, 13.41)), requested[1]);
});

test('browser fallback normalizes data exactly like the backend', () => {
  assert.deepEqual(normalizeForecast(forecastPayload()), normalizeServerForecast(forecastPayload()));
  assert.deepEqual(normalizePlaces({ results: [
    { id: 1, name: 'Berlin', latitude: 52.52, longitude: 13.41, country: 'Germany', admin1: 'Berlin' },
    { name: 'Bad', latitude: 999, longitude: 0 },
  ] }), [{ id: 1, name: 'Berlin', country: 'Germany', region: 'Berlin', latitude: 52.52, longitude: 13.41 }]);
});

test('browser fallback rejects malformed payloads', () => {
  assert.throws(() => normalizeForecast({}), OpenMeteoError);
  assert.throws(() => normalizePlaces({ results: 'nope' }), OpenMeteoError);
  assert.throws(() => normalizePlaces(null), OpenMeteoError);
});

test('browser fallback fetch helpers mirror the API responses and errors', async () => {
  const places = await fetchSearch('berlin', { fetchImpl: async () => ({ ok: true, json: async () => ({ results: [] }) }) });
  assert.deepEqual(places, { results: [] });
  const forecast = await fetchForecast(52.52, 13.41, { fetchImpl: async () => ({ ok: true, json: async () => forecastPayload() }) });
  assert.equal(forecast.current.temperature, 20);

  const offline = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(fetchSearch('berlin', { fetchImpl: offline }), /Unable to reach the weather service/);
  const down = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(fetchForecast(52.52, 13.41, { fetchImpl: down }), /temporarily unavailable/);
  const garbage = async () => ({ ok: true, json: async () => { throw new SyntaxError('bad json'); } });
  await assert.rejects(fetchSearch('berlin', { fetchImpl: garbage }), /invalid response/);
  const rejected = async () => ({ ok: true, json: async () => ({ error: true }) });
  await assert.rejects(fetchForecast(52.52, 13.41, { fetchImpl: rejected }), /invalid response/);
});