import { createServer } from 'node:http';
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { deleteSession, findSession, pruneSessions, saveSession, sessionKey } from './sessions.mjs';

try {
  process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const { demoVendors, getOrders, isReportingPeriod, sapMode, sapVendor } = await import('./orders.mjs');
const { changePurchaseOrder, deliverySlots, listPurchaseOrders, receivedReportRows, WorkflowError } = await import('./purchase-orders.mjs');

const email = process.env.VENDOR_EMAIL?.trim().toLowerCase();
const password = process.env.VENDOR_PASSWORD;
const port = Number(process.env.PORT ?? 4173);
if (!email || !password || Buffer.byteLength(password) > 1024) {
  throw new Error('Set VENDOR_EMAIL and a non-empty VENDOR_PASSWORD of at most 1024 bytes.');
}

const deriveKey = promisify(scrypt);
async function makeAccount(accountEmail, secret, vendors, role) {
  const salt = createHmac('sha256', sessionKey).update('password-salt:' + accountEmail).digest();
  const passwordKey = await deriveKey(secret, salt, 32);
  const scope = JSON.stringify([sapMode, vendors.map(vendor => vendor.vendorId)]);
  const version = createHmac('sha256', sessionKey).update(passwordKey).update(scope).digest('hex');
  return { email: accountEmail, salt, passwordKey, vendors, version, role };
}

const primaryAccount = await makeAccount(email, password, sapMode ? [sapVendor] : demoVendors, 'team');
const accounts = new Map([[email, primaryAccount]]);
if (!sapMode) {
  for (const vendor of demoVendors) {
    const secret = process.env[vendor.passwordSetting];
    if (!secret) continue;
    if (accounts.has(vendor.email) || Buffer.byteLength(secret) > 1024) {
      throw new Error('Invalid demo vendor account configuration.');
    }
    accounts.set(vendor.email, await makeAccount(vendor.email, secret, [vendor], 'vendor'));
  }
}
const sessionLifetime = 8 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const attempts = new Map();

const files = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/login', 'login.html', 'text/html; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/favicon.svg', 'favicon.svg', 'image/svg+xml'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/po-workflow.js', 'po-workflow.js', 'text/javascript; charset=utf-8'],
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

async function readBody(req, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

pruneSessions();
setInterval(() => {
  const now = Date.now();
  pruneSessions();
  for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
}, 60_000).unref();

async function handlePurchaseOrders(req, res, url, account) {
  const json = (status, body) => send(res, status, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8' });
  if (!account) return json(401, { error: 'Sign in required.' });
  if (sapMode) return json(503, { error: 'Purchase order and inward updates are pending the SAP write connection.' });
  const vendorId = url.searchParams.get('vendorId') ?? account.vendors[0].vendorId;
  const vendor = account.vendors.find(item => item.vendorId === vendorId);
  if (!vendor) return json(403, { error: 'This account cannot view that vendor.' });
  if (req.method === 'GET') {
    return json(200, { vendorId, vendorName: vendor.vendorName, role: account.role, deliverySlots,
      orders: listPurchaseOrders(vendorId) });
  }
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  if (req.headers.origin !== url.origin || req.headers['content-type']?.split(';')[0] !== 'application/json') {
    return json(403, { error: 'Open a fresh portal page and try again.' });
  }

  const body = await readBody(req, 16_384);
  if (body === null) return json(413, { error: 'The order form is too large.' });
  try {
    const order = changePurchaseOrder(account, vendorId, JSON.parse(body));
    return json(200, { order });
  } catch (error) {
    if (error instanceof WorkflowError) return json(error.status, { error: error.message });
    if (error instanceof SyntaxError) return json(400, { error: 'Invalid order form.' });
    throw error;
  }
}

const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const server = createServer(async (req, res) => {
  try {
    const host = req.headers.host;
    if (!hosts.has(host)) return send(res, 400, 'Invalid host.');
    const url = new URL(req.url, `http://${host}`);
    const { pathname: path } = url;
    const token = /(?:^|;\s*)vendor_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
    const signedInAccount = findSession(token, accounts);
    const method = req.method;

    if (method === 'POST' && (path === '/login' || path === '/logout')) {
      const origin = req.headers.origin;
      const sameOrigin = origin === `http://${host}`
        || ((!origin || origin === 'null') && req.headers['sec-fetch-site'] === 'same-origin');
      if (!sameOrigin) {
        return showLogin(res, 403, 'This form could not be verified. Open a fresh sign-in page and try again.');
      }

      if (path === '/logout') {
        deleteSession(token);
        return redirect(res, '/login', { 'Set-Cookie': cookie('', 0) });
      }
      if (signedInAccount) return redirect(res, '/');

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
      const body = await readBody(req, 4096);
      if (body === null) return send(res, 413, 'Form is too large.', { Connection: 'close' });

      const form = new URLSearchParams(body);
      const candidate = form.get('password') ?? '';
      const account = accounts.get(form.get('email')?.trim().toLowerCase());
      const { salt, passwordKey } = account ?? primaryAccount;
      const candidateKey = await deriveKey(candidate, salt, 32);
      if (!timingSafeEqual(candidateKey, passwordKey) || !account) {
        return showLogin(res, 401, 'The email or password is incorrect.');
      }

      attempts.delete(address);
      deleteSession(token);
      const newToken = randomBytes(32).toString('hex');
      saveSession(newToken, account, Date.now() + sessionLifetime);
      return redirect(res, '/', { 'Set-Cookie': cookie(newToken, sessionLifetime / 1000) });
    }

    if (path === '/api/purchase-orders') {
      await handlePurchaseOrders(req, res, url, signedInAccount);
      return;
    }

    if (method !== 'GET') return send(res, 405, 'Method not allowed.');
    if (path === '/login') return signedInAccount ? redirect(res, '/') : showLogin(res);
    if (path === '/' && !signedInAccount) return redirect(res, '/login');
    if (['/app.js', '/po-workflow.js'].includes(path) && !signedInAccount) return send(res, 401, 'Sign in required.');

    if (path === '/api/orders') {
      const json = { 'Content-Type': 'application/json; charset=utf-8' };
      if (!signedInAccount) return send(res, 401, JSON.stringify({ error: 'Sign in required.' }), json);

      const days = Number(url.searchParams.get('days') ?? '30');
      if (!isReportingPeriod(days)) {
        return send(res, 400, JSON.stringify({ error: 'Choose 7, 30 or 90 days.' }), json);
      }

      const availableVendors = signedInAccount.vendors.map(({ vendorId, vendorName }) => ({ vendorId, vendorName }));
      const vendorId = url.searchParams.get('vendorId') ?? availableVendors[0].vendorId;
      const vendor = availableVendors.find(item => item.vendorId === vendorId);
      if (!vendor) return send(res, 403, JSON.stringify({ error: 'This account cannot view that vendor.' }), json);

      try {
        const report = await getOrders(days, vendor);
        if (!sapMode) report.orders.push(...receivedReportRows(vendorId, report.from, report.to));
        return send(res, 200, JSON.stringify({ ...report, availableVendors, demoWorkflow: !sapMode }), json);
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
