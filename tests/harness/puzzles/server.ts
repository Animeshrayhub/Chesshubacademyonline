/**
 * Local harness server for the student puzzle screen.
 *
 * Serves the built browser app and runs the REAL puzzle API routes (`/api/puzzles/attempt`,
 * `/api/puzzles/result`) and the REAL engine against an in-memory database, with a fake login.
 * Nothing here can reach a Supabase project, Lichess, R2 or any other network.
 *
 *   control:  POST /ctl/reset {pool, now?}   GET /ctl/state   POST /ctl/clock {iso}   POST /ctl/db {historyDown}
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';

const PORT = Number(process.env.HARNESS_PORT || 4320);
process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${PORT}/sb`;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'harness-anon-key-not-a-real-key-000000';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'harness-service-key-not-a-real-key-0000';

const { fakeAdmin, notesWith } = await import('../../unit/puzzles/_fakeAdmin');
const { session } = await import('./fakeAuth');
const { defaultDeps } = await import('@/lib/puzzles/resolver');
const { parseStudentStats } = await import('@/lib/students/stats');
const attemptRoute = await import('@/app/api/puzzles/attempt/route');
const resultRoute = await import('@/app/api/puzzles/result/route');

const DIST = path.join(__dirname, 'dist');

// ── puzzles the harness can serve (all replayed by the engine before use) ──────────────────────
const MATE_FEN = '6k1/5ppp/8/8/8/8/5PPP/R3R1K1 w - - 0 1';
const COMBO_FEN = 'r1bqkb1r/pppp1ppp/2n5/4p3/2B1n3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4';
const mate = (id: string, rating = 1100) => ({ id, rating, fen: MATE_FEN, solution: ['e1e8'], themes: ['mateIn1'], category: 'TACTICS', sideToMove: 'white' as const });
const combo = { id: 'combo', rating: 1300, fen: COMBO_FEN, solution: ['c4f7', 'e8f7', 'f3e5', 'c6e5', 'd1h5'], themes: ['fork'], category: 'TACTICS', sideToMove: 'white' as const };
// a pawn that must become a KNIGHT (a queen is wrong), and a line whose quickest finish is not the planned one
const knightPromo = { id: 'kp', rating: 1500, fen: '8/4P1k1/8/8/8/8/8/6K1 w - - 0 1', solution: ['e7e8n'], themes: ['underPromotion'], category: 'TACTICS', sideToMove: 'white' as const };
const slowMate = { id: 'sm', rating: 1300, fen: MATE_FEN, solution: ['a1a2', 'g8h8', 'e1e8'], themes: ['mate'], category: 'TACTICS', sideToMove: 'white' as const };
const POOLS: Record<string, any[]> = {
  normal: [mate('m1'), mate('m2'), mate('m3'), mate('m4'), mate('m5'), mate('m6'), combo],
  single: [mate('m1')],
  comboOnly: [combo],
  promo: [knightPromo],
  slowmate: [slowMate],
  empty: [],
};

function installPool(name: string) {
  const pool = POOLS[name] ?? POOLS.normal;
  Object.assign(defaultDeps, {
    academy: async () => [],
    academyById: async () => null,
    r2Configured: () => false,
    r2ByTheme: async () => [],
    r2ByBand: async () => [],
    r2ById: async () => null,
    lichessById: async () => null,
    lichessDaily: async () => null,
    fallback: { TACTICS: pool, CHECKMATE: pool, ENDGAME: pool, CALCULATION: pool, MIXED: pool },
  });
}

// ── a clock the tests can move (the engine reads Date.now) ────────────────────────────────────
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const setClock = (iso: string) => {
  offset = 0;
  offset = Date.parse(iso) - realNow();
};

function seed(pool = 'normal', stats: Record<string, any> = {}) {
  fakeAdmin.reset();
  installPool(pool);
  fakeAdmin.seed('student_profiles', [
    { id: 'p1', user_id: 'u-s1', notes: notesWith({ xp: 0, shields: 0, tacticalRating: 1200, ...stats }) },
    { id: 'p2', user_id: 'u-s2', notes: notesWith({ xp: 0, shields: 0, tacticalRating: 1200 }) },
  ]);
  fakeAdmin.seed('puzzle_results', []);
  fakeAdmin.seed('student_activities', []);
  setClock('2026-11-10T06:00:00Z'); // 11:30 on 10 Nov, India
}
seed();

// ── http ───────────────────────────────────────────────────────────────────────────────────
const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => resolve(d));
  });
const json = (res: http.ServerResponse, status: number, body: any) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body ?? null));
};
const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };

const USERS: Record<string, { id: string; role: string }> = {
  s1: { id: 'u-s1', role: 'STUDENT' },
  s2: { id: 'u-s2', role: 'STUDENT' },
  coach: { id: 'u-coach', role: 'COACH' },
};

async function callRoute(handler: (r: NextRequest) => Promise<Response>, req: http.IncomingMessage, url: URL, body: string, res: http.ServerResponse) {
  const as = (req.headers['x-as'] as string) || url.searchParams.get('as') || 's1';
  session.user = USERS[as] ?? null; // read synchronously by the route's first statement
  const nreq = new NextRequest(`http://127.0.0.1:${PORT}${url.pathname}`, {
    method: req.method,
    headers: { 'content-type': 'application/json' },
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body || '{}',
  });
  const out = await handler(nreq);
  const text = await out.text();
  res.writeHead(out.status, { 'content-type': 'application/json', 'cache-control': out.headers.get('cache-control') || 'no-store' });
  res.end(text);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/app.js' || url.pathname === '/app.css')) {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const full = path.join(DIST, file);
      if (!fs.existsSync(full)) return json(res, 404, { error: 'run the build first' });
      res.writeHead(200, { 'content-type': mime[path.extname(full)] || 'text/plain', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(full));
    }

    if (url.pathname === '/api/puzzles/attempt' && req.method === 'POST') {
      return await callRoute(attemptRoute.POST as any, req, url, await readBody(req), res);
    }
    if (url.pathname === '/api/puzzles/result') {
      const handler = req.method === 'POST' ? resultRoute.POST : resultRoute.GET;
      return await callRoute(handler as any, req, url, await readBody(req), res);
    }

    // ── test control ──
    if (url.pathname === '/ctl/reset' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)) || '{}');
      seed(b.pool || 'normal', b.stats || {});
      if (b.now) setClock(b.now);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/ctl/clock' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)) || '{}');
      setClock(b.iso);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/ctl/db' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)) || '{}');
      if (b.historyDown) fakeAdmin.selectErrors['puzzle_results'] = { message: 'connection reset by peer' };
      else delete fakeAdmin.selectErrors['puzzle_results'];
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/ctl/state') {
      const row = fakeAdmin.rows('student_profiles').find((r) => r.id === 'p1')!;
      return json(res, 200, {
        stats: parseStudentStats(row.notes),
        results: fakeAdmin.rows('puzzle_results').filter((r) => r.student_id === 'p1'),
        activities: fakeAdmin.rows('student_activities'),
        now: new Date(Date.now()).toISOString(),
      });
    }

    json(res, 404, { error: 'not found' });
  } catch (e: any) {
    console.error('[harness] error', e);
    json(res, 500, { error: String(e?.message || e) });
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`HARNESS_READY http://127.0.0.1:${PORT}`));
