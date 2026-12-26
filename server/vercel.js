// Adapts the shared node:http handler (server/app.js) to Vercel Functions.
// Vercel maps each file in api/ to its own URL (api/weather.js -> /api/weather)
// and calls the default export with Node's request and response objects.
import { createRequestHandler } from './app.js';
import { createWeatherService } from './weather-service.js';

// Module scope survives across invocations on a warm function instance, so the
// weather cache, request coalescing and rate-limit counters behave like the
// long-running local server for as long as the instance stays warm.
const sharedHandler = createRequestHandler({ service: createWeatherService() });

export function createVercelFunction(pathname, options) {
  const handle = options ? createRequestHandler(options) : sharedHandler;
  return async function handler(request, response) {
    // Pin the pathname the shared router sees so routing never depends on how
    // the platform reports request.url; the query string is preserved as-is.
    const { search } = new URL(request.url ?? pathname, 'http://localhost');
    request.url = `${pathname}${search}`;
    await handle(request, response);
  };
}
