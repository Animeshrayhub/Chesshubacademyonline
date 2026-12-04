/**
 * Local classroom harness server.
 *
 *  - runs the REAL server actions / mutation code (src/actions/classroom.ts, src/lib/classroom-v2/*)
 *    against an in-memory database;
 *  - emulates Supabase Realtime (broadcast + presence) over Server-Sent Events, including the REST
 *    broadcast endpoint the real server code POSTs to;
 *  - serves the bundled browser app.
 *
 * It never talks to the network beyond 127.0.0.1.
 *
 *   npx vite-node --config tests/harness/classroom/vite.config.ts tests/harness/classroom/server.ts
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.HARNESS_PORT || 4310);
process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${PORT}/sb`;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'harness-anon-key-not-a-real-key-000000';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'harness-service-key-not-a-real-key-0000';

const { db } = await import('../../unit/classroom/_fakeDb');
const { userStore } = await import('./fakeAuth');
const actions: Record<string, (...a: any[]) => Promise<any>> = (await import('@/actions/classroom')) as any;
const { getCanonicalClassroomSnapshot } = await import('@/lib/classroom-v2/server');
const { isUserClassMember } = await import('@/lib/classes/membership'); // what the classroom PAGE checks on entry
const { DEFAULT_INITIAL_FEN } = await import('@/lib/classroom-v2/constants');
const { decodeStoredAttendance } = await import('@/lib/classes/attendance');

const DIST = path.join(__dirname, 'dist');
let latencyMs = 0; // artificial delay added to every server action (see /ctl/latency)
const CLASS_ID = 'class-harness-1';
const SESSION_ID = '10000000-0000-4000-8000-000000000001';

const USERS: Record<string, any> = {
  coach: { id: 'u-coach', role: 'COACH', firstName: 'Anna', lastName: 'Coach' },
  student1: { id: 'u-s1', role: 'STUDENT', firstName: 'Ravi', lastName: 'Kumar' },
  student2: { id: 'u-s2', role: 'STUDENT', firstName: 'Mira', lastName: 'Shah' },
  outsider: { id: 'u-out', role: 'STUDENT', firstName: 'Olly', lastName: 'Outsider' },
  coach2: { id: 'u-coach2', role: 'COACH', firstName: 'Bob', lastName: 'OtherCoach' },
};

function seed() {
  db.reset();
  db.seed('users', Object.values(USERS).map((u) => ({ id: u.id, role: u.role, first_name: u.firstName, last_name: u.lastName })));
  db.seed('coach_profiles', [
    { id: 'cp-1', user_id: 'u-coach', title: 'Coach' },
    { id: 'cp-2', user_id: 'u-coach2', title: 'Coach' },
  ]);
  db.seed('student_profiles', [
    { id: 'sp-1', user_id: 'u-s1' },
    { id: 'sp-2', user_id: 'u-s2' },
    { id: 'sp-out', user_id: 'u-out' },
  ]);
  db.seed('classes', [
    { id: CLASS_ID, coach_id: 'cp-1', status: 'LIVE', class_type: 'GROUP', duration_minutes: 60, scheduled_start: new Date().toISOString() },
    { id: 'class-other', coach_id: 'cp-2', status: 'LIVE', class_type: 'GROUP' },
  ]);
  db.seed('class_students', [
    { id: 'cs1', class_id: CLASS_ID, student_id: 'sp-1', archived_at: null },
    { id: 'cs2', class_id: CLASS_ID, student_id: 'sp-2', archived_at: null },
  ]);
  db.seed('live_sessions', [{ id: SESSION_ID, class_id: CLASS_ID, status: 'active', started_at: new Date().toISOString() }]);
  db.seed('live_session_board_state', [
    {
      session_id: SESSION_ID, fen: DEFAULT_INITIAL_FEN, moves: [], current_move_index: -1,
      board_controller_id: '', allow_illegal_moves: false, updated_at: new Date().toISOString(),
    },
  ]);
  db.seed('classroom_chat', []);
}
seed();

// ── Realtime emulation ──────────────────────────────────────────────────────────────────────
type Sub = { res: http.ServerResponse; sid: string; key: string; meta?: any };
const topics = new Map<string, Set<Sub>>();
const sse = (s: Sub, data: any) => { try { s.res.write(`data: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ } };
function presenceState(topic: string) {
  const state: Record<string, any[]> = {};
  for (const s of topics.get(topic) ?? []) if (s.meta) (state[s.key] ??= []).push(s.meta);
  return state;
}
function emitPresence(topic: string) {
  const state = presenceState(topic);
  for (const s of topics.get(topic) ?? []) sse(s, { kind: 'presence', state });
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────
const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => resolve(d)); });
const json = (res: http.ServerResponse, status: number, body: any) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body ?? null));
};
const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.map': 'application/json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  try {
    // static app
    const isOld = url.pathname === '/old' || url.pathname.startsWith('/old/');
    const appPath = isOld ? url.pathname.replace(/^\/old/, '') || '/' : url.pathname;
    if (req.method === 'GET' && (appPath === '/' || appPath === '/app.js' || appPath === '/app.css')) {
      const file = appPath === '/' ? 'index.html' : appPath.slice(1);
      const full = path.join(isOld ? path.join(__dirname, 'dist-old') : DIST, file);
      if (!fs.existsSync(full)) return json(res, 404, { error: 'run the build first' });
      res.writeHead(200, { 'content-type': mime[path.extname(full)] || 'text/plain', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(full));
    }

    // what src/app/classroom/[classId]/page.tsx hands the provider
    if (req.method === 'GET' && url.pathname === '/boot') {
      const user = USERS[url.searchParams.get('as') || ''];
      if (!user) return json(res, 401, { error: 'Unauthorized' });
      const role = user.role.toLowerCase();
      if (!(await isUserClassMember(user.id, user.role, CLASS_ID))) return json(res, 403, { error: 'Unauthorized' });
      const snapshot = await getCanonicalClassroomSnapshot(CLASS_ID, SESSION_ID, user.id, role);
      const students = ['student1', 'student2'].map((k, i) => ({
        studentProfileId: `sp-${i + 1}`, userId: USERS[k].id, firstName: USERS[k].firstName, lastName: USERS[k].lastName, email: '',
      }));
      return json(res, 200, {
        snapshot, classId: CLASS_ID, sessionId: SESSION_ID, userId: user.id,
        userName: `${user.firstName} ${user.lastName}`, role, students, coachName: 'Coach Anna Coach',
      });
    }

    // every server action, run for the "logged-in" user named in the header
    if (req.method === 'POST' && url.pathname === '/rpc') {
      const { name, args } = JSON.parse((await readBody(req)) || '{}');
      if (latencyMs > 0) await new Promise((r) => setTimeout(r, latencyMs)); // simulate a real network round trip
      const fn = actions[name];
      if (typeof fn !== 'function') return json(res, 404, { error: `no action ${name}` });
      const user = USERS[String(req.headers['x-user'] || '')] ?? null;
      const result = await userStore.run(user, () => fn(...(args || [])));
      return json(res, 200, result ?? null);
    }

    // browser → server realtime
    if (req.method === 'GET' && url.pathname === '/rt/stream') {
      const topic = url.searchParams.get('topic') || '';
      const sub: Sub = { res, sid: url.searchParams.get('sid') || '', key: url.searchParams.get('key') || '' };
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': open\n\n');
      (topics.get(topic) ?? topics.set(topic, new Set()).get(topic)!).add(sub);
      sse(sub, { kind: 'open' });
      req.on('close', () => { topics.get(topic)?.delete(sub); if (sub.meta) emitPresence(topic); });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/rt/send') {
      const { topic, event, payload, sid } = JSON.parse(await readBody(req));
      for (const s of topics.get(topic) ?? []) if (s.sid !== sid) sse(s, { kind: 'broadcast', event, payload });
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/rt/track') {
      const { topic, sid, meta } = JSON.parse(await readBody(req));
      for (const s of topics.get(topic) ?? []) if (s.sid === sid) s.meta = meta;
      emitPresence(topic);
      return json(res, 200, { ok: true });
    }

    // what the REAL server code POSTs to (Supabase Realtime REST broadcast)
    if (req.method === 'POST' && url.pathname === '/sb/realtime/v1/api/broadcast') {
      const { messages } = JSON.parse(await readBody(req));
      for (const m of messages) for (const s of topics.get(m.topic) ?? []) sse(s, { kind: 'broadcast', event: m.event, payload: m.payload });
      return json(res, 202, { ok: true });
    }

    // test control / inspection
    if (req.method === 'GET' && url.pathname === '/ctl/state') {
      return json(res, 200, {
        board: db.tables['live_session_board_state']?.[0],
        chat: db.tables['classroom_chat'],
        // what the class_attendance table holds, and what the app reads it back as
        attendance: (db.tables['class_attendance'] ?? []).map((r: any) => ({ student: r.student_id, stored: r.status, ...decodeStoredAttendance(r.status, r.feedback) })),
        classStatus: db.tables['classes']?.[0]?.status,
        subscribers: Object.fromEntries([...topics].map(([t, s]) => [t, s.size])),
      });
    }
    if (req.method === 'POST' && url.pathname === '/ctl/reset') { seed(); latencyMs = 0; return json(res, 200, { ok: true }); }
    // the class_attendance status rule: narrow = production as the migrations define it
    if (req.method === 'POST' && url.pathname === '/ctl/attendance') {
      const mode = url.searchParams.get('mode') || 'wide';
      if (mode === 'narrow') {
        db.checks['class_attendance'] = (row: any) =>
          ['PRESENT', 'ABSENT'].includes(row.status)
            ? null
            : { code: '23514', message: 'new row for relation "class_attendance" violates check constraint "class_attendance_status_check"' };
      } else if (mode === 'fail-sp2') {
        db.checks['class_attendance'] = (row: any) => (row.student_id === 'sp-2' ? { code: '23503', message: 'foreign key violation' } : null);
      } else {
        delete db.checks['class_attendance'];
      }
      return json(res, 200, { mode });
    }
    if (req.method === 'POST' && url.pathname === '/ctl/latency') { latencyMs = Number(url.searchParams.get('ms') || 0); return json(res, 200, { latencyMs }); }
    // simulate a dropped realtime socket for one user (their main channel and their private-chat channel)
    if (req.method === 'POST' && url.pathname === '/ctl/drop') {
      const uid = url.searchParams.get('uid') || '';
      let dropped = 0;
      for (const [topic, subs] of topics) {
        for (const s of [...subs]) {
          if (s.key === uid || topic.endsWith(`:u:${uid}`)) { subs.delete(s); try { s.res.end(); } catch { /* gone */ } dropped++; }
        }
        emitPresence(topic);
      }
      return json(res, 200, { dropped });
    }
    if (req.method === 'POST' && url.pathname === '/ctl/board') {
      Object.assign(db.tables['live_session_board_state'][0], JSON.parse(await readBody(req)));
      return json(res, 200, { ok: true });
    }

    json(res, 404, { error: 'not found' });
  } catch (err: any) {
    console.error('[harness]', err);
    json(res, 500, { error: String(err?.message || err) });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`HARNESS_READY http://127.0.0.1:${PORT}`));
