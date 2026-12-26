# Weather Now

A responsive weather dashboard built for the Frontend Mentor "Weather app" challenge, extended with
a small dependency-free Node.js backend. The dashboard also works without the backend: when
`/api/*` is unavailable the browser talks to Open-Meteo directly. The project deploys to Vercel as
is: static files are served from `public/` and the API runs as Vercel Functions in `api/`.

## Features

- Search any place worldwide (Open-Meteo Geocoding API, powered by GeoNames) with a debounced,
  keyboard-accessible combobox: `Escape` closes the list, `ArrowUp`/`ArrowDown` reopen and move the
  highlight, `Enter` selects.
- Current conditions: temperature, condition icon, feels-like, humidity, wind, precipitation.
- 7-day daily forecast with high/low temperatures and condition icons.
- Hourly forecast with a day selector (dropdown or clickable day cards), scrolled to the current hour.
- Metric / Imperial units with per-measurement overrides, persisted in `localStorage`; switching
  units updates the existing DOM in place instead of re-rendering.
- Loading, no-results, and API-error states with retry, matching the supplied designs.
- Focus states, live-region announcements, and reduced-motion support.
- Works with or without the Node backend: if the page is hosted statically (or the backend cannot
  reach Open-Meteo), the browser calls the same public Open-Meteo endpoints directly.

## Stack

- Frontend: semantic HTML, modern CSS (custom properties, grid), vanilla ES modules. No build step.
- Backend: Node.js `node:http` server (Node >= 22) using only built-in modules (`node:http`,
  `node:zlib`, `node:fs`, ...). No runtime dependencies. The same request handler is exposed as
  Vercel Functions for deployment.
- Data: Open-Meteo Forecast + Geocoding APIs (free, no API key for non-commercial use).
- Tests (dev dependencies only): `node:test`, jsdom for the headless smoke test, Playwright for the
  real Chromium check.

## Getting started

```bash
npm install          # dev dependencies for smoke/browser checks (nothing is needed to run the app)
npm start            # serve on http://127.0.0.1:3000
npm run dev          # same, with auto-restart on change (node --watch)
npm test             # unit + HTTP tests (node:test)
npm run test:smoke   # headless integration test: real frontend + real server (jsdom)
npm run test:browser # real Chromium check via Playwright (search, units, days, mobile, fallback)
npm run test:coverage # unit + HTTP tests with Node's built-in coverage report
npm run check        # syntax-check every JavaScript file
PORT=8080 npm start  # custom port; see .env.example
```

Environment variables (optional): `PORT` (default `3000`) and `HOST` (default `127.0.0.1`). To load
them from a file, copy `.env.example` to `.env` and run `node --env-file=.env server.js`.

## Deploying to Vercel

The repository deploys with no build step and no environment variables:

1. Push the repository to GitHub.
2. In the Vercel dashboard choose **Add New → Project** and import the repository, or run
   `npx vercel` (preview) / `npx vercel --prod` from the project folder.
3. Deploy. The app is served at `/`, and `/api/health`, `/api/locations` and `/api/weather` are
   available on the same domain.

The Framework Preset is **Other**; `vercel.json` pins the settings so nothing needs configuring by
hand:

| Path | Served by | Notes |
| --- | --- | --- |
| `public/` | Vercel CDN (static) | `index.html`, `styles.css`, `public/scripts/*.js`, `public/assets/*`. Set as `outputDirectory`, so it is the only folder deployed as static output; `server/`, `api/`, `tests/` and project config are never exposed. |
| `api/*.js` | Vercel Functions (Node.js) | One function per endpoint. Each calls `server/vercel.js`, which wraps the same request handler as the local server. |
| `vercel.json` | Configuration | Security headers for static files (the same CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy` the local server sends), `maxDuration: 20` (room for the two 8s upstream attempts to finish and return typed JSON errors), `regions: ["fra1"]`, and `installCommand` that skips installing the dev-only jsdom/Playwright packages. |

Because the functions reuse `server/app.js`, input validation, JSON error shapes, caching, request
coalescing, gzip/brotli compression, `HEAD` handling, `405` responses and rate limiting behave like
the local server, with these serverless differences:

- Rate-limit counters and the weather cache are held in memory per function instance, so limits
  are best-effort across instances and caches start cold on new instances.
- Unknown `/api/*` paths (for example `/api/unknown`) are answered by Vercel's own 404 rather than
  the local server's JSON `404` body.
- `regions` is set to `fra1` (Frankfurt) because Open-Meteo's upstream API is hosted in Europe;
  change or remove it in `vercel.json` to deploy functions elsewhere.
- Static files are served and compressed by the CDN instead of the in-memory static cache and
  ETag logic in `server/app.js`, which remain in use for local `npm start`.

## How it works

```
browser ──► Node server (/api/locations, /api/weather) ──► Open-Meteo
```

1. `public/scripts/app.js` calls the local backend first (caching, rate limiting, retries,
   compression).
2. If the backend rejects input with `400`, that error is shown as-is.
3. Otherwise (no backend on a static host, unreachable provider, timeout) the request is retried
   against the public Open-Meteo APIs directly from the browser.
4. Both paths use the same URL builders and payload normalizers in `public/scripts/open-meteo.js`,
   so the
   rendered data is identical; the CSP `connect-src` allows those two Open-Meteo origins.

## Backend API

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | Liveness probe (never rate-limited). |
| `GET /api/locations?q=<name>` | Location search; returns `{ results: [...] }`. |
| `GET /api/weather?latitude=<lat>&longitude=<lon>` | Normalized 7-day forecast in metric units; conversion happens in the browser. |

Only `GET`/`HEAD` are accepted (405 otherwise). API behaviour:

- **Validation:** coordinates must be finite and within ±90/±180; `q` must be 2–100 characters with
  no control characters. Invalid input returns `400`; unknown API routes return `404`.
- **Upstream calls:** 8s timeout per attempt. Timeouts are not retried (a second attempt would
  outlast the 15s client/server request budget); other failures are retried once after 300ms and
  then surface as typed `502`/`504` JSON errors.
- **Caching:** searches 1h, forecasts 5m. Cache and in-flight requests are bounded to 500 entries;
  identical concurrent requests share one upstream call.
- **Rate limiting:** 120 API requests/min per client IP, answered with `429` + `Retry-After`.
- **Static files:** the local server only serves an explicit allowlist from `public/` (`index.html`,
  `styles.css`, the four browser scripts in `public/scripts/`, and `/assets/*`) with security
  headers (CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`). Path traversal, NUL bytes, backslashes, trailing slashes and unknown
  extensions return `404`; private files (server code, tests, config) are never exposed. On Vercel
  the CDN serves the same `public/` files with the same security headers set in `vercel.json`.

See the next section for how the API and static files are served efficiently.

## Performance

The refactored hot paths avoid repeated disk I/O, repeated compression, and redundant DOM work:

- **Static file cache:** each public file is read once and kept in memory (bounded to 256 entries),
  revalidated with `stat()` against `mtimeMs`/`size` so an edited file is picked up without
  restarting, while unchanged files skip `realpath()`/`readFile()`. (Used by the local server; on
  Vercel the CDN serves `public/` directly.)
- **Compression:** compressible assets (HTML, CSS, JS, SVG, TTF) and JSON over 1 KB are compressed
  with brotli (quality 4) when the client accepts `br`, otherwise gzip, with
  `Vary: Accept-Encoding` and an accurate `Content-Length`. Compressed bytes are cached per file and
  per JSON payload.
- **ETag revalidation:** static files send strong ETags derived from size + mtime (with a per-encoding
  suffix such as `-br`/`-gzip`), so matching `If-None-Match` requests get `304 Not Modified` with an
  empty body instead of re-downloading the file.
- **JSON payload cache:** serialized and compressed API responses are cached in a `WeakMap` keyed by
  the response object; the weather cache returns the same object per location, so repeat requests
  skip both `JSON.stringify` and compression.
- **Client:** `Intl` formatters are cached (`dateLabel`, `precipitation`), hourly entries are grouped
  per day once per forecast (`groupHoursByDay`), and switching units updates the existing text nodes
  in place instead of rebuilding the daily/hourly grids and their images.

Measured with the project's benchmark on localhost (Node 26 + Chromium):

| Metric | Before | After |
| --- | --- | --- |
| First-visit transfer | ~1.02 MB | ~0.52 MB |
| Reload wire bytes | ~63 KB | ~2.6 KB |
| `/api/weather` on the wire | 11.6 KB | 766 B (gzip) |
| `GET /styles.css` per request | 0.79 ms | 0.55 ms |
| `GET` 239 KB font file | 1.73 ms | 1.14 ms |
| Units toggle handler | 5.7 ms | 1.1 ms |
| `dateLabel()` | ~88 µs/call | ~2.7 µs/call |

## Testing

- `npm test` — `node:test` suites:
  - `tests/weather.test.js`: unit conversion, WMO code mapping, date/hour labels, `groupHoursByDay`.
  - `tests/open-meteo.test.js`: browser fallback parity — URLs, normalization and error handling
    match the backend.
  - `tests/server.test.js`: routing, validation, caching/coalescing, rate limiting, compression,
    ETag/304, path traversal and malformed URLs.
  - `tests/vercel.test.js`: the Vercel Function wrapper (`server/vercel.js`) — pinned endpoint
    paths, query-string forwarding, shared JSON errors, security headers and `405` handling.
- `npm run test:smoke` — runs the real frontend in jsdom against the real server with a stubbed
  upstream: initial render, units toggle, day selection, keyboard search flow, persistence.
- `npm run test:browser` — Playwright/Chromium: search and selection, units, day switching, hourly
  scroll position, mobile overflow, and the direct Open-Meteo fallback with `/api/*` stubbed to fail;
  fails on any console error, page error, or failed request.
- `npm run check` — `node --check` on every JavaScript file (server, API functions, client,
  tests).

## Project structure

```
public/index.html                 App shell (markup only; content is rendered by public/scripts/app.js)
public/styles.css                 All styling, responsive breakpoints at 1200/1000/600/360px
public/scripts/app.js             Frontend controller: state, rendering, search, units, a11y
public/scripts/weather.js         Pure helpers: unit conversion, WMO codes, labels, day grouping, formatters
public/scripts/open-meteo.js      Shared Open-Meteo URL builders/normalizers + browser fallback client
public/scripts/file-guard.js      Explains how to run the app when index.html is opened via file://
public/assets/                    Fonts, icons and backgrounds from the challenge kit
api/health.js                     Vercel Function: GET /api/health
api/locations.js                  Vercel Function: GET /api/locations
api/weather.js                    Vercel Function: GET /api/weather
server/vercel.js                  Wraps the shared request handler as Vercel Functions
server.js                         Entry point for local use: port/host config, graceful shutdown
server/app.js                     Request handler: routing, static cache, compression, ETag, security, rate limit
server/weather-service.js         Open-Meteo client: validation, caching, coalescing, retries, normalization
tests/weather.test.js             node:test: unit conversion, codes, labels, day grouping
tests/open-meteo.test.js          node:test: browser fallback parity
tests/server.test.js              node:test: HTTP server behaviour
tests/vercel.test.js              node:test: Vercel Function wrapper behaviour
tests/smoke.mjs                   Headless end-to-end check (jsdom + real server)
tests/browser-check.mjs           Real Chromium end-to-end check (Playwright)
vercel.json                       Vercel config: static output, security headers, function settings
design/                           Reference designs from the challenge kit
package.json                      Scripts and dev dependencies (no runtime dependencies)
.env.example                      PORT / HOST defaults for local use
LICENSE                           GNU General Public License v3.0
```

## Notes and limitations

- Open-Meteo is free for non-commercial use; a commercial licence requires an API key.
- The local server (or the Vercel deployment) is recommended (caching, rate limiting, retries,
  compression), but the app also runs from any static host thanks to the browser fallback. The
  fallback needs the browser itself to have internet access.
- On Vercel, the in-memory weather cache and rate-limit counters are per function instance, so
  they are not shared across instances; see the deployment section above for the rest of the
  serverless differences.
- `index.html` must be served over `http(s)://`; opening it via `file://` blocks ES modules, and
  `public/scripts/file-guard.js` shows a notice explaining how to run the server.
- Units are converted client-side from metric source data, so switching units never refetches.
- Postal-code search coverage depends on the upstream GeoNames index: US ZIP codes match
  (e.g. `10115` -> New York), but some countries' codes (e.g. Germany) are not searchable by
  code alone. Every result always shows its region and country, and `city, country`
  qualifiers (e.g. `Paris, Texas`) disambiguate same-name places.
- The hourly list shows the selected day in the location's local time; "today" starts at the
  current hour but earlier hours remain reachable by scrolling up.
- Design and assets (c) Frontend Mentor; weather data (c) Open-Meteo; location data (c) GeoNames.
