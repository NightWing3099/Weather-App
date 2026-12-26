// Shared Open-Meteo request and normalization logic.
// The Node backend imports the URL builders and normalizers so both code paths
// ask for and validate identical data, while the browser uses the fetch helpers
// as a fallback when the backend is unavailable (static hosting, preview
// servers) or cannot reach the provider itself.

export class OpenMeteoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OpenMeteoError';
  }
}

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const CURRENT_FIELDS = [
  'temperature_2m', 'relative_humidity_2m', 'apparent_temperature',
  'precipitation', 'weather_code', 'wind_speed_10m', 'is_day',
];
const HOURLY_FIELDS = ['temperature_2m', 'weather_code', 'is_day'];
const DAILY_FIELDS = ['weather_code', 'temperature_2m_max', 'temperature_2m_min'];
const isNumberOrNull = (value) => value === null || Number.isFinite(value);
const validTime = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value);
const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

export function buildSearchUrl(query) {
  const url = new URL(GEOCODING_URL);
  url.search = new URLSearchParams({ name: query, count: '8', language: 'en', format: 'json' }).toString();
  return url;
}

export function buildForecastUrl(latitude, longitude) {
  const url = new URL(FORECAST_URL);
  url.search = new URLSearchParams({
    latitude: Number(latitude).toFixed(4), longitude: Number(longitude).toFixed(4),
    current: CURRENT_FIELDS.join(','), hourly: HOURLY_FIELDS.join(','),
    daily: DAILY_FIELDS.join(','), timezone: 'auto', forecast_days: '7',
    temperature_unit: 'celsius', wind_speed_unit: 'kmh', precipitation_unit: 'mm',
  }).toString();
  return url;
}

function assertForecast(data) {
  const current = data?.current;
  const daily = data?.daily;
  const hourly = data?.hourly;
  const validSeries = (series, fields, timeValidator) =>
    Array.isArray(series?.time) && series.time.length > 0 &&
    series.time.every(timeValidator) && fields.every((field) =>
      Array.isArray(series[field]) && series[field].length === series.time.length &&
      series[field].every(isNumberOrNull));

  if (!validTime(current?.time) || !CURRENT_FIELDS.every((key) => isNumberOrNull(current[key])) ||
      typeof data.timezone !== 'string' ||
      !validSeries(daily, DAILY_FIELDS, validDate) || daily.time.length !== 7 ||
      !validSeries(hourly, HOURLY_FIELDS, validTime)) {
    throw new OpenMeteoError('The weather service returned incomplete data. Please try again.');
  }
}

export function normalizeForecast(data) {
  assertForecast(data);
  const { current, daily, hourly } = data;
  return {
    timezone: data.timezone,
    current: {
      time: current.time,
      temperature: current.temperature_2m,
      feelsLike: current.apparent_temperature,
      humidity: current.relative_humidity_2m,
      wind: current.wind_speed_10m,
      precipitation: current.precipitation,
      code: current.weather_code,
      isDay: current.is_day,
    },
    daily: daily.time.map((date, i) => ({
      date, code: daily.weather_code[i],
      high: daily.temperature_2m_max[i], low: daily.temperature_2m_min[i],
    })),
    hourly: hourly.time.map((time, i) => ({
      time, temperature: hourly.temperature_2m[i], code: hourly.weather_code[i], isDay: hourly.is_day[i],
    })),
  };
}

export function normalizePlaces(data) {
  if (!data || typeof data !== 'object' || (data.results !== undefined && !Array.isArray(data.results))) {
    throw new OpenMeteoError('The location service returned an invalid response.');
  }
  return (data.results ?? []).filter((place) =>
    place && typeof place.name === 'string' && Number.isFinite(place.latitude) &&
    Math.abs(place.latitude) <= 90 && Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180
  ).map((place) => ({
    id: place.id, name: place.name,
    country: typeof place.country === 'string' ? place.country : '',
    region: typeof place.admin1 === 'string' ? place.admin1 : '',
    latitude: place.latitude, longitude: place.longitude,
  }));
}

async function getJSON(url, { signal, fetchImpl = fetch } = {}) {
  const isAbort = (error) => error.name === 'AbortError' || error.name === 'TimeoutError';
  let response;
  try {
    response = await fetchImpl(url, { signal, headers: { Accept: 'application/json' } });
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new OpenMeteoError('Unable to reach the weather service. Check your connection and try again.');
  }
  if (!response.ok) throw new OpenMeteoError('The weather provider is temporarily unavailable. Please try again.');
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new OpenMeteoError('The weather service returned an invalid response. Please try again.');
  }
  if (!data || typeof data !== 'object' || data.error) {
    throw new OpenMeteoError('The weather service returned an invalid response. Please try again.');
  }
  return data;
}

// Mirrors GET /api/locations so the caller can swap one for the other.
export async function fetchSearch(query, options = {}) {
  return { results: normalizePlaces(await getJSON(buildSearchUrl(query), options)) };
}

// Mirrors GET /api/weather.
export async function fetchForecast(latitude, longitude, options = {}) {
  return normalizeForecast(await getJSON(buildForecastUrl(latitude, longitude), options));
}