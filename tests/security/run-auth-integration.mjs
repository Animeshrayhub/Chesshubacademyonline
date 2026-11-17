/**
 * Isolated authentication security test.
 *
 *   node tests/security/run-auth-integration.mjs <appDir> <label> [--skip-build]
 *
 * <appDir> must be a checkout WITHOUT .env files (e.g. a git worktree), so no real
 * Supabase URL or key exists in the process. Every Supabase call goes to the local
 * fake server in tests/security/fake-supabase. Results are written to
 * tests/security/results/<label>.json and printed as a table.
 */
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IDS, ANON_KEY, SERVICE_ROLE_KEY, WRONG_SECRET, accessToken, signJwt, TEST_JWT_SECRET, CLASS_ID,
} from './fake-supabase/fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [appDir, label = 'run', ...flags] = process.argv.slice(2);
if (!appDir) throw new Error('usage: run-auth-integration.mjs <appDir> <label> [--skip-build]');

const FAKE_PORT = 54399;
const APP_PORT = 3100;
const SUPABASE_URL = `http://127.0.0.1:${FAKE_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}`;
const COOKIE = 'sb-127-auth-token'; // project ref derived from host "127.0.0.1:54399"

for (const f of ['.env', '.env.local', '.env.production', '.env.production.local']) {
  if (fs.existsSync(path.join(appDir, f))) {
    throw new Error(`Refusing to run: ${f} exists in ${appDir}. Tests must not see real credentials.`);
  }
}

const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  USERPROFILE: process.env.USERPROFILE,
  APPDATA: process.env.APPDATA,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  NEXT_TELEMETRY_DISABLED: '1',
  NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SITE_URL: APP,
  // Default: deliberately ON, to prove a production build ignores mock auth even if
  // the variable is set by mistake. Pass --mock-auth=off to model production as it is
  // configured today (variable unset).
  ...(flags.includes('--mock-auth=off') ? {} : { NEXT_PUBLIC_MOCK_AUTH: 'true' }),
};

const procs = [];
const stop = () => procs.forEach((p) => { try { process.platform === 'win32' ? execSync(`taskkill /pid ${p.pid} /T /F`, { stdio: 'ignore' }) : p.kill('SIGTERM'); } catch {} });
process.on('exit', stop);

async function waitFor(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url, { redirect: 'manual' }); if (r.status < 600) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timeout waiting for ${url}`);
}

const cookieFor = (access, refresh = 'no-refresh') =>
  `${COOKIE}=${encodeURIComponent(JSON.stringify([access, refresh, null, null]))}`;

async function get(p, cookie) {
  const r = await fetch(APP + p, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  let body = null;
  const text = await r.text();
  try { body = JSON.parse(text); } catch { body = text.slice(0, 120); }
  return { status: r.status, location: r.headers.get('location') || '', setCookie: r.headers.get('set-cookie') || '', body };
}

const results = [];
function check(name, ok, observed) {
  results.push({ name, pass: !!ok, observed });
}

async function main() {
  const fake = spawn(process.execPath, [path.join(here, 'fake-supabase', 'server.mjs'), String(FAKE_PORT)], { stdio: 'inherit' });
  procs.push(fake);
  await waitFor(`${SUPABASE_URL}/__test/log`, 10000);

  if (!flags.includes('--skip-build')) {
    console.log(`[${label}] building ${appDir} ...`);
    execSync('npx next build', { cwd: appDir, env, stdio: 'inherit' });
  }
  const app = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['next', 'start', '-p', String(APP_PORT), '-H', '127.0.0.1'], { cwd: appDir, env, stdio: 'ignore', shell: process.platform === 'win32' });
  procs.push(app);
  await waitFor(`${APP}/api/health`, 120000);

  // ---- tokens ----
  const validAdmin = accessToken(IDS.admin);
  const validStudent = accessToken(IDS.student);
  const forgedAdmin = accessToken(IDS.admin, { secret: WRONG_SECRET });
  const unsignedAdmin = accessToken(IDS.admin, { alg: 'none' });
  const expiredAdmin = accessToken(IDS.admin, { expiresIn: -60 });
  const [h, , s] = validStudent.split('.');
  const adminPayload = accessToken(IDS.admin).split('.')[1];
  const tamperedToAdmin = `${h}.${adminPayload}.${s}`; // student's signature, admin's claims
  const ghostUser = signJwt({ sub: '99999999-9999-4999-8999-999999999999', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }, TEST_JWT_SECRET);
  const mockAdmin = 'owner-admin@example.test:ADMIN';

  // ---- /api/auth/me (getCurrentUser, used by API routes and server actions) ----
  const me = async (tok) => (await get('/api/auth/me', tok ? cookieFor(tok) : undefined)).body;
  let r;
  r = await me(null);            check('No cookie -> unauthenticated', r?.authenticated === false, r);
  r = await me(validAdmin);      check('Valid admin token -> ADMIN', r?.authenticated && r.user.role === 'ADMIN', r);
  r = await me(validStudent);    check('Valid student token -> STUDENT', r?.authenticated && r.user.role === 'STUDENT', r);
  r = await me(forgedAdmin);     check('Forged admin token (wrong key) -> rejected', r?.authenticated === false, r);
  r = await me(unsignedAdmin);   check('Unsigned (alg=none) admin token -> rejected', r?.authenticated === false, r);
  r = await me(expiredAdmin);    check('Expired admin token -> rejected', r?.authenticated === false, r);
  r = await me(tamperedToAdmin); check('Tampered token (student sig, admin claims) -> rejected', r?.authenticated === false, r);
  r = await me(ghostUser);       check('Validly signed token for non-existent user -> rejected', r?.authenticated === false, r);
  r = await me(mockAdmin);       check('Mock "email:ADMIN" cookie -> rejected', r?.authenticated === false, r);

  r = await me(accessToken(IDS.metaEscalator));
  check('user_metadata.role=ADMIN + "admin" email, no profile -> provisioned as STUDENT', r?.authenticated && r.user.role === 'STUDENT', r);
  r = await me(accessToken(IDS.provisionedCoach));
  check('Server-set app_metadata.role=COACH, no profile -> provisioned as COACH (legit flow kept)', r?.authenticated && r.user.role === 'COACH', r);
  r = await me(accessToken(IDS.adminPrefixStudent));
  check('Email starting "admin@" with DB role STUDENT -> STUDENT', r?.authenticated && r.user.role === 'STUDENT', r);
  const profiles = await (await fetch(`${SUPABASE_URL}/__test/profiles`)).json();
  const esc = profiles.find((p) => p.id === IDS.metaEscalator);
  check('Escalator row written to users table with role STUDENT (not ADMIN)', esc && esc.role === 'STUDENT', esc || null);

  // ---- middleware-protected pages ----
  const page = (p, tok, refresh) => get(p, tok ? cookieFor(tok, refresh) : undefined);
  const isLogin = (x) => x.status >= 300 && x.status < 400 && x.location.includes('/login');
  const isUnauth = (x) => x.status >= 300 && x.status < 400 && x.location.includes('/unauthorized');
  const notRedirected = (x) => x.status < 300 || x.status >= 400;
  let p;
  p = await page('/dashboard/admin');                 check('Admin page, no cookie -> /login', isLogin(p), p.status + ' ' + p.location);
  p = await page('/dashboard/admin', validAdmin);     check('Admin page, valid admin -> allowed', notRedirected(p), p.status + ' ' + p.location);
  p = await page('/dashboard/admin', validStudent);   check('Admin page, valid student -> /unauthorized', isUnauth(p), p.status + ' ' + p.location);
  p = await page('/dashboard/coach', validCoach());   check('Coach page, valid coach -> allowed', notRedirected(p), p.status + ' ' + p.location);
  p = await page('/dashboard/admin', forgedAdmin);    check('Admin page, forged admin token -> /login', isLogin(p), p.status + ' ' + p.location);
  p = await page('/dashboard/admin', unsignedAdmin);  check('Admin page, unsigned token -> /login', isLogin(p), p.status + ' ' + p.location);
  p = await page('/dashboard/admin', expiredAdmin);   check('Admin page, expired token, no refresh -> /login', isLogin(p), p.status + ' ' + p.location);
  p = await page('/dashboard/admin', tamperedToAdmin);check('Admin page, tampered token -> /login', isLogin(p), p.status + ' ' + p.location);
  p = await page('/dashboard/admin', mockAdmin);      check('Admin page, mock "email:ADMIN" cookie -> /login', isLogin(p), p.status + ' ' + p.location);

  // Legitimate session refresh: expired access token + valid refresh token.
  const tokRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON_KEY }, body: JSON.stringify({ email: 'student-one@example.test', password: 'Pw-student-1!' }) });
  const sess = await tokRes.json();
  p = await page('/dashboard/student', accessToken(IDS.student, { expiresIn: -60 }), sess.refresh_token);
  check('Student page, expired access + valid refresh -> allowed and cookie renewed', notRedirected(p) && p.setCookie.includes(COOKIE), p.status + ' ' + (p.setCookie ? 'set-cookie present' : 'no set-cookie'));

  // ---- seed routes ----
  r = await get('/api/seed');
  check('/api/seed (account reset route) -> 404, touches nothing', r.status === 404, r.status);
  const log = await (await fetch(`${SUPABASE_URL}/__test/log`)).json();
  check('No Supabase admin-user API calls were made', !log.some((l) => l.includes('/auth/v1/admin')), log.filter((l) => l.includes('/auth/v1/admin')));
  r = await get('/api/seed/capturing-pieces');                          check('Content seeder, no cookie -> 401', r.status === 401, r.status);
  r = await get('/api/seed/capturing-pieces', cookieFor(validStudent)); check('Content seeder, student -> 403', r.status === 403, r.status);
  r = await get('/api/seed/capturing-pieces', cookieFor(forgedAdmin));  check('Content seeder, forged admin token -> 401', r.status === 401, r.status);
  r = await get('/api/seed/capturing-pieces', cookieFor(validAdmin));   check('Content seeder, valid admin -> allowed', r.status === 200, r.status);

  // ---- Step B: API routes that used to have no auth / no role check ----
  const otherStudent = accessToken(IDS.adminPrefixStudent); // a real student, not in the class
  r = await get('/api/blog?status=draft');                          check('Blog API (drafts), no cookie -> 401', r.status === 401, r.status);
  r = await get('/api/blog?status=draft', cookieFor(validStudent)); check('Blog API (drafts), student -> 403', r.status === 403, r.status);
  r = await get('/api/blog?status=draft', cookieFor(forgedAdmin));  check('Blog API (drafts), forged admin token -> 401', r.status === 401, r.status);
  r = await get('/api/blog?status=draft', cookieFor(validAdmin));   check('Blog API (drafts), admin -> 200', r.status === 200, r.status);

  const cs = `/api/class-status/${CLASS_ID}`;
  r = await get(cs);                              check('Class status (has join links), no cookie -> 401', r.status === 401, r.status);
  r = await get(cs, cookieFor(otherStudent));     check('Class status, student NOT in class -> 403', r.status === 403, r.status);
  r = await get(cs, cookieFor(validStudent));     check('Class status, enrolled student -> 200 with link', r.status === 200 && !!r.body?.zoomJoinUrl, r.status);
  r = await get(cs, cookieFor(validCoach()));     check('Class status, assigned coach -> 200', r.status === 200, r.status);
  r = await get(cs, cookieFor(validAdmin));       check('Class status, admin -> 200', r.status === 200, r.status);

  const su = (b, p2) => `/api/signed-url?bucket=${b}&path=${encodeURIComponent(p2)}`;
  r = await get(su('certificates', 'certs/student-one.pdf'));                          check('Signed URL, no cookie -> 401', r.status === 401, r.status);
  r = await get(su('certificates', 'certs/student-one.pdf'), cookieFor(validStudent)); check('Signed URL, student OWN certificate -> redirect to file', r.status === 307, r.status);
  r = await get(su('certificates', 'certs/someone-else.pdf'), cookieFor(validStudent));check("Signed URL, student OTHER student's certificate -> 403", r.status === 403, r.status);
  r = await get(su('submissions', 'any/file.pdf'), cookieFor(validStudent));           check('Signed URL, student other bucket -> 403', r.status === 403, r.status);
  r = await get(su('submissions', 'any/file.pdf'), cookieFor(validCoach()));           check('Signed URL, coach -> redirect to file', r.status === 307, r.status);

  // ---- report ----
  const passed = results.filter((x) => x.pass).length;
  console.log(`\n[${label}] ${passed}/${results.length} checks passed\n`);
  for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'}  ${x.name}`);
  fs.mkdirSync(path.join(here, 'results'), { recursive: true });
  fs.writeFileSync(path.join(here, 'results', `${label}.json`), JSON.stringify({ label, at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  stop();
  process.exit(passed === results.length ? 0 : 1);
}

function validCoach() { return accessToken(IDS.coach); }

main().catch((e) => { console.error(e); stop(); process.exit(2); });
