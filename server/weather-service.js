import {
  OpenMeteoError, buildForecastUrl, buildSearchUrl,
  normalizeForecast as normalizeForecastData, normalizePlaces,
} from '../public/scripts/open-meteo.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

// Shared with the browser fallback so both paths accept exactly the same payloads.
export function normalizeForecast(data) {
  try {
    return normalizeForecastData(data);
  } catch (error) {
    if (error instanceof OpenMeteoError) throw new ApiError(502, error.message);
    throw error;
  }
}

export function createWeatherService({ fetchImpl = fetch, now = Date.now, timeoutMs = 8000, retryDelayMs = 300, maxEntries = 500 } = {}) {
  const cache = new Map();
  const pending = new Map();

  async function cached(key, ttl, load) {
    const existing = cache.get(key);
    if (existing && existing.expires > now()) return existing.value;
    if (pending.has(key)) return pending.get(key);
    // Bound both cached results and in-flight requests to protect server memory.
    if (pending.size >= maxEntries) throw new ApiError(503, 'The weather service is busy. Please try again shortly.');
    const request = (async () => {
      const value = await load();
      cache.delete(key);
      while (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
      cache.set(key, { value, expires: now() + ttl });
      return value;
    })();
    pending.set(key, request);
    try {
      return await request;
    } finally {
      pending.delete(key);
    }
  }

  async function attempt(url) {
    try {
      const response = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new ApiError(502, 'The weather provider is temporarily unavailable. Please try again.');
      const data = await response.json();
      if (!data || typeof data !== 'object' || data.error) {
        throw new ApiError(502, 'The weather provider returned an invalid response.');
      }
      return data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        throw new ApiError(504, 'The weather service took too long to respond. Please try again.');
      }
      throw new ApiError(502, 'Unable to connect to the weather service. Please try again.');
    }
  }

  // One retry with a short backoff absorbs transient provider blips without
  // exposing them to users; persistent failures still surface as typed errors.
  // Timeouts are not retried: the attempt already spent the whole timeout
  // budget, and a second one would outlast the client and server request limits.
  async function upstream(url) {
    try {
      return await attempt(url);
    } catch (error) {
      if (error instanceof ApiError && error.status === 504) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      return attempt(url);
    }
  }

  return {
    async search(query) {
      const q = typeof query === 'string' ? query.trim() : '';
      if (q.length < 2 || q.length > 100 || /[\u0000-\u001f\u007f]/u.test(q)) {
        throw new ApiError(400, 'Enter a place name between 2 and 100 characters.');
      }
      return cached(`search:${q.toLowerCase()}`, 60 * 60 * 1000, async () => {
        const data = await upstream(buildSearchUrl(q));
        try {
          return normalizePlaces(data);
        } catch (error) {
          if (error instanceof OpenMeteoError) throw new ApiError(502, error.message);
          throw error;
        }
      });
    },

    async forecast(latitude, longitude) {
      const parseCoordinate = (value, limit) => {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const number = Number(value);
        return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
      };
      const lat = parseCoordinate(latitude, 90);
      const lon = parseCoordinate(longitude, 180);
      if (lat === null || lon === null) throw new ApiError(400, 'Valid latitude (-90 to 90) and longitude (-180 to 180) are required.');
      // Four decimal places exceed the resolution needed for weather forecasts.
      const coordinates = { latitude: lat.toFixed(4), longitude: lon.toFixed(4) };
      return cached(`forecast:${coordinates.latitude},${coordinates.longitude}`, 5 * 60 * 1000, async () => {
        return normalizeForecast(await upstream(buildForecastUrl(lat, lon)));
      });
    },
  };
}