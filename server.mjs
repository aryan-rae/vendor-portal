import { createServer } from 'node:http';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const { getOrders, isReportingPeriod } = await import('./orders.mjs');

const email = process.env.VENDOR_EMAIL?.trim().toLowerCase();
const password = process.env.VENDOR_PASSWORD;
const port = Number(process.env.PORT ?? 4173);
if (!email || !password || Buffer.byteLength(password) > 1024) {
  throw new Error('Set VENDOR_EMAIL and a non-empty VENDOR_PASSWORD of at most 1024 bytes.');
}

const deriveKey = promisify(scrypt);
const salt = randomBytes(32);
const passwordKey = await deriveKey(password, salt, 32);
const sessionLifetime = 8 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const sessions = new Map();
const attempts = new Map();

const files = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/login', 'login.html', 'text/html; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
].map(async ([path, file, type]) => [
  path, { body: await readFile(new URL(file, import.meta.url), 'utf8'), type },
])));

function cookie(value, maxAge) {
  return `vendor_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

function send(res, status, body = '', headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com",
    ...headers,
  });
  res.end(body);
}

function redirect(res, path, headers) {
  send(res, 303, '', { Location: path, ...headers });
}

function showLogin(res, status = 200, error = '', headers = {}) {
  const { body, type } = files.get('/login');
  send(res, status, body.replace('<!-- login-error -->', error ? `<p class="login-error" role="alert">${error}</p>` : ''), {
    'Content-Type': type,
    ...headers,
  });
}

async function readForm(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 4096) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

setInterval(() => {
  const now = Date.now();
  for (const [key, expiry] of sessions) if (expiry <= now) sessions.delete(key);
  for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
}, 60_000).unref();

const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const server = createServer(async (req, res) => {
  try {
    const host = req.headers.host;
    if (!hosts.has(host)) return send(res, 400, 'Invalid host.');
    const url = new URL(req.url, `http://${host}`);
    const { pathname: path } = url;
    const token = /(?:^|;\s*)vendor_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
    const signedIn = (sessions.get(token) ?? 0) > Date.now();
    const method = req.method;

    if (method === 'POST' && (path === '/login' || path === '/logout')) {
      const origin = req.headers.origin;
      const sameOrigin = origin === `http://${host}`
        || ((!origin || origin === 'null') && req.headers['sec-fetch-site'] === 'same-origin');
      if (!sameOrigin) {
        return showLogin(res, 403, 'This form could not be verified. Open a fresh sign-in page and try again.');
      }

      if (path === '/logout') {
        sessions.delete(token);
        return redirect(res, '/login', { 'Set-Cookie': cookie('', 0) });
      }
      if (signedIn) return redirect(res, '/');

      const type = req.headers['content-type']?.split(';')[0];
      if (type !== 'application/x-www-form-urlencoded') return send(res, 415, 'Invalid form format.');
      const address = req.socket.remoteAddress;
      const now = Date.now();
      let entry = attempts.get(address);
      if (!entry || entry.until <= now) {
        entry = { count: 0, until: now + attemptWindow };
        attempts.set(address, entry);
      }
      if (entry.count >= 8) {
        return showLogin(res, 429, 'Too many sign-in attempts. Try again in a few minutes.', {
          'Retry-After': String(Math.ceil((entry.until - now) / 1000)),
        });
      }
      entry.count += 1;
      const form = await readForm(req);
      if (!form) return send(res, 413, 'Form is too large.', { Connection: 'close' });

      const candidate = form.get('password') ?? '';
      const candidateKey = await deriveKey(candidate, salt, 32);
      const emailMatches = form.get('email')?.trim().toLowerCase() === email;
      if (!timingSafeEqual(candidateKey, passwordKey) || !emailMatches) {
        return showLogin(res, 401, 'The email or password is incorrect.');
      }

      attempts.delete(address);
      sessions.delete(token);
      const newToken = randomBytes(32).toString('hex');
      sessions.set(newToken, Date.now() + sessionLifetime);
      return redirect(res, '/', { 'Set-Cookie': cookie(newToken, sessionLifetime / 1000) });
    }

    if (method !== 'GET') return send(res, 405, 'Method not allowed.');
    if (path === '/login') return signedIn ? redirect(res, '/') : showLogin(res);
    if (path === '/' && !signedIn) return redirect(res, '/login');
    if (path === '/app.js' && !signedIn) return send(res, 401, 'Sign in required.');

    if (path === '/api/orders') {
      const json = { 'Content-Type': 'application/json; charset=utf-8' };
      if (!signedIn) return send(res, 401, JSON.stringify({ error: 'Sign in required.' }), json);

      const days = Number(url.searchParams.get('days') ?? '30');
      if (!isReportingPeriod(days)) {
        return send(res, 400, JSON.stringify({ error: 'Choose 7, 30 or 90 days.' }), json);
      }

      try {
        return send(res, 200, JSON.stringify(await getOrders(days)), json);
      } catch {
        return send(res, 502, JSON.stringify({ error: 'SAP data is unavailable. Try again in a moment.' }), json);
      }
    }

    const file = files.get(path);
    if (!file) return send(res, 404, 'Page not found.');
    send(res, 200, file.body, { 'Content-Type': file.type });
  } catch (error) {
    console.error('Portal request failed:', error.message);
    if (!res.headersSent) send(res, 500, 'Something went wrong. Try again.');
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Licious Vendor Portal at http://localhost:${port}/`));
