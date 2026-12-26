import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import { ApiError, createWeatherService } from './weather-service.js';

// Static assets live in public/, the same directory Vercel serves from its CDN,
// so only this folder is ever exposed — never server code, tests or config.
const PUBLIC_ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.ttf': 'font/ttf',
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

// Payloads above this size are compressed (brotli when offered, otherwise gzip).
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.svg', '.ttf']);
const COMPRESSION_THRESHOLD = 1024;
const MAX_CACHED_FILES = 256;
const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const compress = (encoding, buffer) => (encoding === 'br'
  ? brotli(buffer, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
  : gzipAsync(buffer));

// Parsed static files, keyed by public path. Entries are revalidated with stat()
// so a running dev server still picks up edited files, while unchanged files are
// served from memory without realpath() or readFile().
const staticFiles = new Map();
// Serialized/compressed JSON keyed by response object; the weather cache hands
// back the same object per location, so repeat requests skip stringify + gzip.
const jsonPayloads = new WeakMap();

function preferredEncoding(request) {
  const header = request.headers['accept-encoding'];
  if (!header) return null;
  const accepted = new Set();
  for (const part of header.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
    const weight = q ? Number(q.slice(2)) : 1;
    if (name && Number.isFinite(weight) && weight > 0) accepted.add(name);
  }
  if (accepted.has('br')) return 'br';
  if (accepted.has('gzip') || accepted.has('*')) return 'gzip';
  return null;
}

const matchesEtag = (header, etag) => header === '*' || header.split(',').some((value) => value.trim() === etag);

async function loadStatic(publicPath) {
  const cached = staticFiles.get(publicPath);
  if (cached) {
    const info = await stat(cached.path);
    if (info.isFile() && info.mtimeMs === cached.mtimeMs && info.size === cached.size) return cached;
  }
  const path = await realpath(resolve(PUBLIC_ROOT, `.${publicPath}`));
  if (!path.startsWith(PUBLIC_ROOT.endsWith(sep) ? PUBLIC_ROOT : PUBLIC_ROOT + sep)) throw new ApiError(404, 'Not found.');
  if (publicPath.startsWith('/assets/') && !path.startsWith(resolve(PUBLIC_ROOT, 'assets') + sep)) {
    throw new ApiError(404, 'Not found.');
  }
  const info = await stat(path);
  if (!info.isFile()) throw new ApiError(404, 'Not found.');
  const extension = extname(path);
  const entry = {
    path, mtimeMs: info.mtimeMs, size: info.size,
    type: TYPES[extension] ?? 'application/octet-stream',
    compressible: COMPRESSIBLE.has(extension),
    body: await readFile(path),
    etag: `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
    variants: new Map(),
  };
  staticFiles.delete(publicPath);
  while (staticFiles.size >= MAX_CACHED_FILES) staticFiles.delete(staticFiles.keys().next().value);
  staticFiles.set(publicPath, entry);
  return entry;
}

async function staticVariant(entry, encoding) {
  let variant = entry.variants.get(encoding);
  if (!variant) {
    variant = { body: await compress(encoding, entry.body), etag: `${entry.etag.slice(0, -1)}-${encoding}"` };
    entry.variants.set(encoding, variant);
  }
  return variant;
}

// The HTTP request listener is exported separately so the same routing, caching,
// compression and rate limiting also back the Vercel Functions in api/.
export function createRequestHandler({ service = createWeatherService(), rateLimit = 120, now = Date.now } = {}) {
  const clients = new Map();

  async function json(response, status, data, method, request) {
    let payload = data && typeof data === 'object' ? jsonPayloads.get(data) : undefined;
    if (!payload) {
      payload = { text: JSON.stringify(data), variants: new Map() };
      if (data && typeof data === 'object') jsonPayloads.set(data, payload);
    }
    const bytes = Buffer.byteLength(payload.text);
    const encoding = bytes >= COMPRESSION_THRESHOLD ? preferredEncoding(request) : null;
    let body = payload.text;
    if (encoding) {
      let variant = payload.variants.get(encoding);
      if (!variant) {
        variant = await compress(encoding, Buffer.from(payload.text));
        payload.variants.set(encoding, variant);
      }
      body = variant;
    }
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': encoding ? body.length : bytes,
      ...(bytes >= COMPRESSION_THRESHOLD ? { Vary: 'Accept-Encoding' } : {}),
      ...(encoding ? { 'Content-Encoding': encoding } : {}),
    });
    response.end(method === 'HEAD' ? undefined : body);
  }

  async function serveStatic(response, request, publicPath) {
    const entry = await loadStatic(publicPath);
    const encoding = entry.compressible && entry.size >= COMPRESSION_THRESHOLD ? preferredEncoding(request) : null;
    const selected = encoding ? await staticVariant(entry, encoding) : { body: entry.body, etag: entry.etag };
    const cacheControl = publicPath.startsWith('/assets/') ? 'public, max-age=86400' : 'no-cache';
    const headers = {
      'Content-Type': entry.type, ETag: selected.etag,
      ...(entry.compressible ? { Vary: 'Accept-Encoding' } : {}),
      ...(encoding ? { 'Content-Encoding': encoding } : {}),
    };
    if (matchesEtag(request.headers['if-none-match'] ?? '', selected.etag)) {
      response.writeHead(304, { ...headers, 'Cache-Control': cacheControl });
      response.end();
      return;
    }
    response.writeHead(200, { ...headers, 'Content-Length': selected.body.length, 'Cache-Control': cacheControl });
    response.end(request.method === 'HEAD' ? undefined : selected.body);
  }

  return async function handleRequest(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', CSP);
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.setHeader('Allow', 'GET, HEAD');
        throw new ApiError(405, 'Method not allowed.');
      }
      const url = new URL(request.url, 'http://localhost');
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw new ApiError(400, 'Invalid URL encoding.');
      }
      if (pathname === '/api/health') return json(response, 200, { status: 'ok' }, request.method, request);

      if (pathname.startsWith('/api/')) {
        const time = now();
        const ip = request.socket.remoteAddress ?? 'unknown';
        let client = clients.get(ip);
        if (!client || time >= client.resetAt) {
          for (const [key, value] of clients) if (time >= value.resetAt) clients.delete(key);
          if (clients.size >= 10000) clients.delete(clients.keys().next().value);
          client = { count: 0, resetAt: time + 60000 };
          clients.set(ip, client);
        }
        if (++client.count > rateLimit) {
          response.setHeader('Retry-After', Math.ceil((client.resetAt - time) / 1000));
          throw new ApiError(429, 'Too many requests. Please wait a minute and try again.');
        }
        if (pathname === '/api/locations') {
          return json(response, 200, { results: await service.search(url.searchParams.get('q')) }, request.method, request);
        }
        if (pathname === '/api/weather') {
          const data = await service.forecast(url.searchParams.get('latitude'), url.searchParams.get('longitude'));
          return json(response, 200, data, request.method, request);
        }
        throw new ApiError(404, 'API endpoint not found.');
      }

      // Only explicit public files are served; source, tests, configuration and .git stay private.
      const publicPath = pathname === '/' ? '/index.html' : pathname;
      if (!['/index.html', '/styles.css', '/scripts/app.js', '/scripts/weather.js', '/scripts/open-meteo.js', '/scripts/file-guard.js'].includes(publicPath) &&
          !publicPath.startsWith('/assets/')) throw new ApiError(404, 'Not found.');
      if (publicPath.includes('\0') || publicPath.includes('\\') || publicPath.split('/').includes('..') ||
          publicPath.endsWith('/') || !TYPES[extname(publicPath)]) throw new ApiError(404, 'Not found.');
      if (publicPath.includes('\0') || publicPath.includes('\\') || publicPath.split('/').includes('..') ||
          publicPath.endsWith('/') || !TYPES[extname(publicPath)]) throw new ApiError(404, 'Not found.');
      await serveStatic(response, request, publicPath);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : ['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 500;
      const message = error instanceof ApiError ? error.message : status === 404 ? 'Not found.' : 'An unexpected server error occurred.';
      if (status === 500) console.error('Request failed:', error);
      if (!response.headersSent) await json(response, status, { error: message }, request.method, request);
      else response.end();
    }
  };
}

export function createApp(options) {
  return createServer(createRequestHandler(options));
}