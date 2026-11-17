/**
 * Local fake Supabase (Auth + a tiny PostgREST subset) for isolated security tests.
 *
 * It never talks to the network. It verifies HS256 JWT signatures and expiry the
 * same way Supabase does, so forged, tampered, unsigned and expired tokens are
 * rejected exactly as the real service would reject them.
 *
 * Usage: node server.mjs <port>
 */
import http from 'node:http';
import { TEST_JWT_SECRET, USERS, PROFILES, TABLES, verifyJwt, makeSession } from './fixtures.mjs';

const port = Number(process.argv[2] || 54399);
const profiles = PROFILES.map((p) => ({ ...p })); // mutable copy (inserts)
const refreshTokens = new Map(); // refresh token -> user id
const requestLog = [];

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : '';
}

/** PostgREST-style auth: service_role JWT, a valid user JWT, or 401. */
function restAuth(req) {
  const token = bearer(req) || req.headers.apikey || '';
  const claims = verifyJwt(token, TEST_JWT_SECRET);
  if (!claims) return { ok: false };
  return { ok: true, role: claims.role, sub: claims.sub };
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : null);
      } catch {
        resolve(null);
      }
    });
  });
}

function filterRows(rows, searchParams) {
  let out = rows;
  for (const [key, value] of searchParams.entries()) {
    if (['select', 'limit', 'order', 'offset', 'on_conflict', 'columns'].includes(key)) continue;
    const eq = /^eq\.(.*)$/.exec(value);
    if (eq) out = out.filter((r) => String(r[key]) === decodeURIComponent(eq[1]));
    const inList = /^in\.\((.*)\)$/.exec(value);
    if (inList) {
      const vals = decodeURIComponent(inList[1]).split(',').map((v) => v.replace(/^"|"$/g, ''));
      out = out.filter((r) => vals.includes(String(r[key])));
    }
    if (value === 'is.null') out = out.filter((r) => r[key] === null || r[key] === undefined);
  }
  return out;
}

function respondRows(req, res, rows) {
  const accept = String(req.headers.accept || '');
  if (accept.includes('vnd.pgrst.object')) {
    if (rows.length !== 1) return send(res, 406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' });
    return send(res, 200, rows[0]);
  }
  return send(res, 200, rows);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const path = url.pathname;
  requestLog.push(`${req.method} ${path}`);

  // ---- test control endpoints ----
  if (path === '/__test/profiles') return send(res, 200, profiles);
  if (path === '/__test/log') return send(res, 200, requestLog);

  // ---- Auth ----
  if (path === '/auth/v1/user' && req.method === 'GET') {
    const claims = verifyJwt(bearer(req), TEST_JWT_SECRET);
    if (!claims || claims.role !== 'authenticated') {
      return send(res, 401, { code: 401, error_code: 'bad_jwt', msg: 'invalid JWT: unable to parse or verify signature' });
    }
    const user = USERS.find((u) => u.id === claims.sub);
    if (!user) return send(res, 403, { code: 403, error_code: 'user_not_found', msg: 'User from sub claim in JWT does not exist' });
    return send(res, 200, { ...user, aud: 'authenticated', role: 'authenticated' });
  }

  if (path === '/auth/v1/token' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    const grant = url.searchParams.get('grant_type');
    let user = null;
    if (grant === 'password') {
      user = USERS.find((u) => u.email === String(body.email || '').toLowerCase() && u.password === body.password) || null;
      if (!user) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
    } else if (grant === 'refresh_token') {
      const uid = refreshTokens.get(body.refresh_token);
      user = USERS.find((u) => u.id === uid) || null;
      if (!user) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token', code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' });
      refreshTokens.delete(body.refresh_token);
    } else {
      return send(res, 400, { msg: 'unsupported grant_type' });
    }
    const session = makeSession(user);
    refreshTokens.set(session.refresh_token, user.id);
    return send(res, 200, session);
  }

  if (path === '/auth/v1/logout') return send(res, 204);

  // Signup endpoint is modelled for completeness: the trigger behaviour itself is
  // tested in SQL (see tests/security/sql). Here signup is disabled.
  if (path === '/auth/v1/signup') return send(res, 422, { code: 422, error_code: 'signup_disabled', msg: 'Signups not allowed for this instance' });

  // ---- PostgREST subset ----
  if (path.startsWith('/rest/v1/')) {
    const auth = restAuth(req);
    if (!auth.ok) return send(res, 401, { code: 'PGRST301', message: 'JWSError JWSInvalidSignature' });
    const table = path.slice('/rest/v1/'.length);

    if (table === 'users') {
      if (req.method === 'GET') {
        // RLS model: service_role sees all; an authenticated user sees all rows (matches
        // the production "Read users list" policy) - sufficient for these tests.
        return respondRows(req, res, filterRows(profiles, url.searchParams));
      }
      if (req.method === 'POST') {
        if (auth.role !== 'service_role') return send(res, 403, { code: '42501', message: 'permission denied' });
        const body = await readBody(req);
        const row = Array.isArray(body) ? body[0] : body;
        if (profiles.some((p) => p.id === row.id)) return send(res, 409, { code: '23505', message: 'duplicate key' });
        profiles.push({ ...row });
        return respondRows(req, res, [row]);
      }
      if (req.method === 'PATCH') {
        if (auth.role !== 'service_role') return send(res, 403, { code: '42501', message: 'permission denied' });
        const body = (await readBody(req)) || {};
        const rows = filterRows(profiles, url.searchParams);
        rows.forEach((r) => Object.assign(r, body));
        return respondRows(req, res, rows);
      }
    }

    if (TABLES[table] && (req.method === 'GET' || req.method === 'HEAD')) {
      return respondRows(req, res, filterRows(TABLES[table], url.searchParams));
    }

    // Any other table: empty reads, accepted writes (no persistence needed for auth tests).
    if (req.method === 'GET' || req.method === 'HEAD') return respondRows(req, res, []);
    const body = await readBody(req);
    const rows = Array.isArray(body) ? body : body ? [body] : [];
    return respondRows(req, res, rows);
  }

  // ---- Storage: signed URLs (service role only) ----
  if (path.startsWith('/storage/v1/object/sign/') && req.method === 'POST') {
    const auth = restAuth(req);
    if (!auth.ok || auth.role !== 'service_role') return send(res, 403, { message: 'forbidden' });
    return send(res, 200, { signedURL: `${path.replace('/storage/v1', '')}?token=fake` });
  }

  return send(res, 404, { message: `fake-supabase: no handler for ${req.method} ${path}` });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`fake-supabase listening on http://127.0.0.1:${port}`);
});

