# Weather Now

A responsive weather dashboard built for the Frontend Mentor "Weather app" challenge,
extended with a small dependency-free Node.js backend.

## Features

- Search any place worldwide (Open-Meteo Geocoding API, powered by GeoNames).
- Current conditions: temperature, condition icon, feels-like, humidity, wind, precipitation.
- 7-day daily forecast with high/low temperatures and condition icons.
- Hourly forecast with a day selector (dropdown or clickable day cards), scrolled to the current hour.
- Metric / Imperial units with per-measurement overrides, persisted in `localStorage`.
- Loading, no-results, and API-error states with retry, matching the supplied designs.
- Keyboard-accessible combobox search, focus states, live-region announcements, reduced-motion support.
- Works with or without the Node backend: if the page is hosted statically (or the backend cannot
  reach Open-Meteo), the browser calls the same public Open-Meteo endpoints directly.

## Stack

- Frontend: semantic HTML, modern CSS (custom properties, grid), vanilla ES modules. No build step.
- Backend: Node.js `node:http` server (Node >= 22). No runtime dependencies.
- Data: Open-Meteo Forecast + Geocoding APIs (free, no API key for non-commercial use).

## Getting started

```bash
npm start          # serve on http://127.0.0.1:3000
npm run dev        # same, with auto-restart on change
npm test           # unit + HTTP tests (node:test)
npm run test:smoke # headless integration test: real frontend + real server (jsdom)
npm run test:browser # real Chromium check via Playwright (search, units, days, mobile)
npm run test:coverage # unit + HTTP tests with Node's built-in coverage report
npm run check      # syntax-check all JavaScript
PORT=8080 npm start  # custom port; see .env.example
```

## Backend API

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | Liveness probe. |
| `GET /api/locations?q=<name>` | Location search; returns `{ results: [...] }` (400 if `q` is missing/too short). |
| `GET /api/weather?latitude=<lat>&longitude=<lon>` | Normalized 7-day forecast in metric units; conversion happens in the browser. |

The backend validates inputs, times out slow upstream calls (8s; timeouts are not retried so
responses stay inside the 15s client/server request budget, other failures are retried once),
caches searches (1h) and forecasts (5m), coalesces duplicate in-flight requests, rate-limits API
routes per client (120/min), and serves only public static files with security headers
(CSP, nosniff, etc.).

The frontend uses this backend first. If `/api/*` is unavailable (for example on a static host or a
preview server) or returns an upstream failure, `scripts/app.js` retries the request against the
public Open-Meteo APIs directly from the browser. Both paths share the URL builders and payload
normalizers in `scripts/open-meteo.js`, so the rendered data is identical either way. The CSP
`connect-src` directive allows those two Open-Meteo origins for this fallback.

## Performance

- Static files are read once and served from memory; entries are revalidated with `stat()`, so an
  edited file is picked up without restarting the server, while unchanged files skip
  `realpath()`/`readFile()`.
- Responses over 1 KB are compressed with brotli (or gzip when brotli is not offered) and the
  compressed bytes are cached per file and per JSON payload (`Vary: Accept-Encoding`).
- Static files and large JSON responses send ETags, so repeat visits receive `304 Not Modified`
  instead of re-downloading the body. Cached forecast objects are stringified and compressed once.
- On the client, `Intl` formatters are cached, hourly entries are indexed per day once per
  forecast, and switching units updates the existing DOM nodes in place instead of rebuilding the
  daily and hourly grids (and their images).

## Project structure

```
index.html               App shell (markup only; content is rendered by scripts/app.js)
styles.css               All styling, responsive breakpoints at 1200/1000/600/360px
scripts/app.js           Frontend controller: state, rendering, search, units, a11y
scripts/weather.js       Shared pure helpers: unit conversion, WMO code mapping, date labels
scripts/open-meteo.js    Shared Open-Meteo URL builders/normalizers + browser fallback client
scripts/file-guard.js    Classic script that explains how to run the app when opened via file://
scripts/smoke.mjs        Headless end-to-end check (jsdom + real server)
scripts/browser-check.mjs Real Chromium end-to-end check (Playwright)
server.js                Entry point: port/host config, graceful shutdown
server/app.js            HTTP server: routing, static files, security, rate limiting
server/weather-service.js Open-Meteo client: validation, caching, normalization
tests/                   node:test suites for pure helpers and the HTTP layer
assets/                  Fonts, icons and backgrounds from the challenge kit
design/                  Reference designs from the challenge kit
```

## Notes and limitations

- Open-Meteo is free for non-commercial use; a commercial licence requires an API key.
- Units are converted client-side from metric source data, so switching units never refetches.
- Postal-code search coverage depends on the upstream GeoNames index: US ZIP codes match
  (e.g. `10115` -> New York), but some countries' codes (e.g. Germany) are not searchable by
  code alone. Every result always shows its region and country, and `city, country`
  qualifiers (e.g. `Paris, Texas`) disambiguate same-name places.
- The hourly list shows the selected day in the location's local time; "today" starts at the
  current hour but earlier hours remain reachable by scrolling up.
- Design and assets (c) Frontend Mentor; weather data (c) Open-Meteo; location data (c) GeoNames.
