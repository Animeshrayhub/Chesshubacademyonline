/**
 * Two-session browser scenarios for the live classroom, against the local harness server.
 *
 *   node tests/harness/classroom/build.mjs
 *   npx vite-node --config tests/harness/classroom/vite.config.ts tests/harness/classroom/server.ts &
 *   node tests/harness/classroom/run.mjs
 *
 * Every scenario uses SEPARATE browser contexts (separate sessions) for coach and student.
 * Exit code is non-zero if any check fails.
 */
import { chromium } from '@playwright/test';

const B = process.env.HARNESS_URL || 'http://127.0.0.1:4310';
const LAYOUT_ONLY = !!process.env.LAYOUT_BASE;
const CHAT_INPUT = 'input[aria-label="Chat message"], form input[type="text"]'; // (works on the build from before the aria-label was added)
const results = [];
const pageErrors = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? '  -> ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = async () => (await fetch(`${B}/ctl/state`)).json();
const reset = async () => fetch(`${B}/ctl/reset`, { method: 'POST' });
const rpc = async (as, name, args) =>
  (await fetch(`${B}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': as }, body: JSON.stringify({ name, args }) })).json();

const browser = await chromium.launch();
const contexts = [];

const BUILD_BASE = process.env.BUILD_BASE || '';
async function open(as, viewport = { width: 1440, height: 900 }, base = BUILD_BASE) {
  const context = await browser.newContext({ viewport });
  contexts.push(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(`${as}: ${e.message}`));
  await page.goto(`${B}${base}/?as=${as}`);
  await page.waitForSelector('#classroom-board', { timeout: 20000 });
  await page.waitForFunction(() => window.__classroom?.connection === 'connected', null, { timeout: 15000 });
  return { page, context, as };
}
const cls = (p) => p.page.evaluate(() => window.__classroom);
async function waitUntil(p, fn, arg, timeout = 4000) {
  try { await p.page.waitForFunction(fn, arg, { timeout }); return true; } catch { return false; }
}

/** click-to-move through the real board UI */
async function move(p, from, to) {
  await p.page.locator(`#classroom-board [data-square="${from}"]`).click();
  await p.page.locator(`#classroom-board [data-square="${to}"]`).click();
}
async function openChatTab(p) {
  await p.page.locator('button:has-text("Chat")').first().click();
  await p.page.waitForSelector(CHAT_INPUT);
}
async function say(p, text) {
  await p.page.fill(CHAT_INPUT, text);
  await p.page.keyboard.press('Enter');
}
const count = (arr, text) => arr.filter((m) => m.text === text).length;

async function closeAll() { for (const c of contexts.splice(0)) await c.close().catch(() => {}); }

// ────────────────────────────────────────────────────────────────────────────────────────────
console.log('\n== 1. Live board: coach ⇄ student ==');
await reset();
if (!LAYOUT_ONLY) {
  const coach = await open('coach');
  const student = await open('student1');
  check('1.1 coach and student both join the same classroom and connect',
    (await cls(coach)).connection === 'connected' && (await cls(student)).connection === 'connected');

  await move(coach, 'e2', 'e4');
  const seen = await waitUntil(student, () => window.__classroom.moves.join() === 'e4', null, 3000);
  check('1.2 student sees the coach\'s move without refreshing', seen, JSON.stringify((await cls(student)).moves));

  await move(student, 'e7', 'e5');
  const back = await waitUntil(coach, () => window.__classroom.moves.join() === 'e4,e5', null, 3000);
  check('1.3 coach sees the student\'s reply without refreshing', back, JSON.stringify((await cls(coach)).moves));

  await sleep(800);
  const [c, s, db] = [await cls(coach), await cls(student), await state()];
  check('1.4 FEN, move list and PGN are identical in both browsers',
    c.fen === s.fen && c.moves.join() === s.moves.join() && c.pgn === s.pgn && c.pgn.includes('e4'), `${c.fen} | ${s.fen}`);
  check('1.5 both browsers match the stored (database) position',
    db.board.fen === c.fen && db.board.moves.length === 2 && db.board.current_move_index === 1,
    `database has ${db.board.moves.length} move(s); coach shows ${c.moves.length}; student shows ${s.moves.length}`);
  check('1.6 no duplicate moves', c.moves.length === 2 && s.moves.length === 2);

  // an out-of-turn / illegal drag must not change anything anywhere
  await move(student, 'e5', 'e3'); // illegal for a pawn
  await sleep(600);
  check('1.7 an illegal move is ignored by both boards and the database',
    (await cls(coach)).moves.length === 2 && (await cls(student)).moves.length === 2 && (await state()).board.moves.length === 2);

  // ── chat ──
  console.log('\n== 2. Chat: coach ⇄ student ==');
  await openChatTab(coach);
  await openChatTab(student);
  await say(coach, 'Welcome Ravi - look at e5!');
  const got = await waitUntil(student, () => window.__classroom.messages.some((m) => m.text === 'Welcome Ravi - look at e5!'), null, 3000);
  check('2.1 student receives the coach\'s message', got);
  await sleep(1500);
  const sm = (await cls(student)).messages;
  check('2.2 the coach\'s message appears exactly once for the student', count(sm, 'Welcome Ravi - look at e5!') === 1, JSON.stringify(sm));
  check('2.3 student sees sender name', (await student.page.locator('text=Anna Coach').count()) > 0);

  await say(student, 'Thanks coach, got it!');
  const reply = await waitUntil(coach, () => window.__classroom.messages.some((m) => m.text === 'Thanks coach, got it!'), null, 3000);
  check('2.4 coach receives the student\'s reply (default tab, no tab-switching needed)', reply);
  await sleep(1500);
  const cm = (await cls(coach)).messages;
  check('2.5 the reply appears exactly once for the coach', count(cm, 'Thanks coach, got it!') === 1, JSON.stringify(cm));
  check('2.6 the reply is visible in the coach\'s chat panel', (await coach.page.locator('text=Thanks coach, got it!').count()) === 1);
  const own = (await cls(student)).messages.find((m) => m.text === 'Thanks coach, got it!');
  check('2.7 the sender sees its own message once, marked sent', count((await cls(student)).messages, 'Thanks coach, got it!') === 1 && own?.status === 'sent', JSON.stringify(own));
  const dbc = (await state()).chat;
  check('2.8 messages are saved once each, under the ids both browsers use',
    dbc.length === 2 && dbc.every((r) => [...cm, ...sm].some((m) => m.id === r.id)), JSON.stringify(dbc.map((r) => r.id)));

  // student whisper must not reach the other student
  const student2 = await open('student2');
  await sleep(500);
  await say(student, 'private question for coach');
  await waitUntil(coach, () => window.__classroom.messages.some((m) => m.text === 'private question for coach'), null, 3000);
  await sleep(1200);
  check('2.9 a student\'s private message reaches the coach', count((await cls(coach)).messages, 'private question for coach') === 1);
  check('2.10 ...and never reaches another student',
    count((await cls(student2)).messages, 'private question for coach') === 0);
  check('2.11 chat history survives a page reload', await (async () => {
    await student2.page.reload();
    await student2.page.waitForFunction(() => window.__classroom?.connection === 'connected', null, { timeout: 15000 });
    await sleep(800);
    const m = (await cls(student2)).messages;
    return count(m, 'Welcome Ravi - look at e5!') === 1 && count(m, 'private question for coach') === 0;
  })());
}
await closeAll();

// ────────────────────────────────────────────────────────────────────────────────────────────
console.log('\n== 3. Access control ==');
await reset();
if (!LAYOUT_ONLY) {
  const denied = await fetch(`${B}/boot?as=outsider`);
  check('3.1 a user who is not in the class is refused entry', denied.status === 403);
  const before = await state();
  const moveTry = await rpc('outsider', 'mutateClassroomMoveAction', ['10000000-0000-4000-8000-000000000001', { from: 'e2', to: 'e4' }, 1, 'x1', undefined]);
  const chatTry = await rpc('outsider', 'mutateClassroomSendChatAction', ['class-harness-1', '10000000-0000-4000-8000-000000000001', 'hi from outside']);
  const lockTry = await rpc('coach2', 'mutateClassroomLockAction', ['10000000-0000-4000-8000-000000000001', true]);
  const snapTry = await rpc('outsider', 'getCanonicalClassroomSnapshotAction', ['class-harness-1', '10000000-0000-4000-8000-000000000001']);
  const after = await state();
  check('3.2 a non-member cannot move, chat or read the board of someone else\'s class',
    moveTry.success === false && chatTry.success === false && snapTry.success === false && !snapTry.data);
  check('3.3 a coach of ANOTHER class cannot control this class', lockTry.success === false);
  check('3.4 none of those attempts changed anything',
    JSON.stringify(before.board) === JSON.stringify(after.board) && after.chat.length === 0);
  const ok = await rpc('student1', 'mutateClassroomSendChatAction', ['class-harness-1', '10000000-0000-4000-8000-000000000001', 'enrolled student can chat']);
  check('3.5 an enrolled student still can', ok.success === true);
}

// ────────────────────────────────────────────────────────────────────────────────────────────
console.log('\n== 4. Two people move at the same instant ==');
await reset();
if (!LAYOUT_ONLY) {
  const coach = await open('coach');
  const student = await open('student1');
  await Promise.all([move(coach, 'e2', 'e4'), move(student, 'd2', 'd4')]);
  await sleep(3500);
  const hs = [await coach.page.evaluate(() => window.__hist), await student.page.evaluate(() => window.__hist)];
  check('4.0 (sanity) both people really did play a move at the same time', hs[0].includes(1) && hs[1].includes(1), JSON.stringify(hs));
  const [c, s, db] = [await cls(coach), await cls(student), await state()];
  check('4.1 both browsers end on the same position', c.fen === s.fen && c.moves.join() === s.moves.join(), `${c.moves} | ${s.moves}`);
  check('4.2 that position is exactly what the database stored (exactly one move won)',
    db.board.fen === c.fen && db.board.moves.length === 1 && c.moves.length === 1, `db=${db.board.moves.length} coach=${c.moves}`);
}
await closeAll();

// ────────────────────────────────────────────────────────────────────────────────────────────
console.log('\n== 5. The server refuses a move another browser already showed ==');
await reset();
if (!LAYOUT_ONLY) {
  const coach = await open('coach');
  const student = await open('student1');
  // A second student is the telling observer: unlike the coach's page (which re-publishes the board after
  // every change), nothing else would ever correct a student who was shown a move the server then refuses.
  const observer = await open('student2');
  // The board gets locked in the database, but this student's browser has not heard about it yet.
  await fetch(`${B}/ctl/board`, { method: 'POST', body: JSON.stringify({ board_controller_id: 'LOCKED' }) });
  await fetch(`${B}/ctl/latency?ms=400`, { method: 'POST' }); // a realistic network round trip for the server's verdict
  await move(student, 'e2', 'e4');
  await sleep(2800);
  const hist = [await coach.page.evaluate(() => window.__hist), await student.page.evaluate(() => window.__hist), await observer.page.evaluate(() => window.__hist)];
  check("5.0 (sanity) the student's move WAS shown on the coach's, the student's and the other student's board before the server refused it",
    hist.every((h) => h.includes(1)), JSON.stringify(hist));
  const [c, s, db] = [await cls(coach), await cls(student), await state()];
  check('5.1 the refused move is taken back from the student\'s board', s.moves.length === 0, JSON.stringify(s.moves));
  check('5.2 ...and from the coach\'s board (no split position)', c.moves.length === 0 && c.fen === db.board.fen, JSON.stringify(c.moves));
  const o = await cls(observer);
  check("5.2b ...and from a second student's board (nobody is left on a position that does not exist)", o.moves.length === 0 && o.fen === db.board.fen, JSON.stringify(o.moves));
  check('5.3 the database never saw the move', db.board.moves.length === 0);
}
await closeAll();

// ────────────────────────────────────────────────────────────────────────────────────────────
console.log('\n== 6. Disconnect and reconnect ==');
await reset();
if (!LAYOUT_ONLY) {
  const coach = await open('coach');
  const student = await open('student1');
  await move(coach, 'e2', 'e4');
  await waitUntil(student, () => window.__classroom.moves.length === 1, null, 3000);

  // Cut the student's connection for real: the browser goes offline AND the realtime socket is dropped
  // (Playwright's offline mode alone does not close a stream that is already open).
  await student.context.setOffline(true);
  await fetch(`${B}/ctl/drop?uid=u-s1`, { method: 'POST' });
  await waitUntil(student, () => window.__classroom.connection !== 'connected', null, 8000);
  check('6.1 the student\'s browser notices it is offline (status is not "connected")', (await cls(student)).connection !== 'connected', (await cls(student)).connection);

  await move(coach, 'e7', 'e5');
  await move(coach, 'g1', 'f3');
  await openChatTab(coach);
  await say(coach, 'can you see this?');
  await sleep(1500);
  check('6.2 while offline the student sees nothing new', (await cls(student)).moves.length === 1);

  await student.context.setOffline(false);
  const caught = await waitUntil(student, () => window.__classroom.moves.join() === 'e4,e5,Nf3', null, 20000);
  check('6.3 after reconnecting the student\'s board catches up to the same position', caught, JSON.stringify((await cls(student)).moves));
  const [c, s] = [await cls(coach), await cls(student)];
  check('6.4 ...identical FEN and move list', c.fen === s.fen && c.moves.join() === s.moves.join());
  const gotMsg = await waitUntil(student, () => window.__classroom.messages.some((m) => m.text === 'can you see this?'), null, 20000);
  check('6.5 the chat message sent during the outage arrives after reconnecting (once)', gotMsg && count((await cls(student)).messages, 'can you see this?') === 1);
  check('6.6 status returns to "connected"', await waitUntil(student, () => window.__classroom.connection === 'connected', null, 15000));

  // the student can play normally afterwards
  await move(student, 'b8', 'c6');
  const ok = await waitUntil(coach, () => window.__classroom.moves.join() === 'e4,e5,Nf3,Nc6', null, 4000);
  check('6.7 play continues normally after the reconnect', ok);
}
await closeAll();

// ────────────────────────────────────────────────────────────────────────────────────────────
console.log('\n== 7. Layout: video + board + chat at desktop / laptop / tablet / phone ==');
const VIEWPORTS = [
  ['desktop 1440x900', 1440, 900],
  ['short laptop 1366x650', 1366, 650],
  ['tablet landscape 1024x768', 1024, 768],
  ['tablet portrait 820x1180', 820, 1180],
  ['phone 390x844', 390, 844],
];
const layoutBase = process.env.LAYOUT_BASE || '';
for (const [label, w, h] of VIEWPORTS) {
  for (const as of ['coach', 'student1']) {
    await reset();
    const p = await open(as, { width: w, height: h }, layoutBase);
    await sleep(700);
    const m = await p.page.evaluate(() => {
      const board = document.querySelector('#classroom-board');
      const zoom = document.querySelector('[data-testid="zoom-stub"]');
      const r = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
      const br = r(board), zr = r(zoom);
      // is every corner of the board really visible (not clipped by an overflow:hidden ancestor / off-screen)?
      const probe = (x, y) => { const el = document.elementFromPoint(x, y); return !!el && !!el.closest('#classroom-board'); };
      const vis = [
        [br.x + 6, br.y + 6], [br.r - 6, br.y + 6], [br.x + 6, br.b - 6], [br.r - 6, br.b - 6],
      ].map(([x, y]) => (x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight ? probe(x, y) : null));
      const overlap = !(br.r <= zr.x || zr.r <= br.x || br.b <= zr.y || zr.b <= br.y);
      let st = document.querySelector('[data-testid="board-status-row"]');
      // (the build from before the change has no status row: find its floating "whose turn" badge instead)
      if (!st) st = [...document.querySelectorAll('div')].filter((d) => /(White|Black)'s Turn/.test(d.textContent || '') && String(d.className).includes('absolute')).sort((a, b) => a.textContent.length - b.textContent.length)[0] || null;
      const sr = st ? r(st) : null;
      const statusOverlap = sr ? !(br.r <= sr.x || sr.r <= br.x || br.b <= sr.y || sr.b <= br.y) : null;
      return { br, zr, vis, overlap, statusOverlap, statusRect: sr, hscroll: document.documentElement.scrollWidth - innerWidth, scrolls: document.documentElement.scrollHeight > innerHeight + 2 };
    });
    // On stacked layouts the page scrolls, so corners below the fold are not "clipped" — scroll to the board first.
    let corners = m.vis;
    if (corners.includes(null)) {
      await p.page.locator('#classroom-board').scrollIntoViewIfNeeded();
      await sleep(150);
      corners = await p.page.evaluate(() => {
        const b = document.querySelector('#classroom-board').getBoundingClientRect();
        const probe = (x, y) => { const el = document.elementFromPoint(x, y); return !!el && !!el.closest('#classroom-board'); };
        return [[b.x + 6, b.y + 6], [b.right - 6, b.y + 6], [b.x + 6, b.bottom - 6], [b.right - 6, b.bottom - 6]]
          .map(([x, y]) => (x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight ? probe(x, y) : null));
      });
    }
    const tag = `${label} / ${as === 'coach' ? 'coach' : 'student'}`;
    check(`7 ${tag}: whole board is visible (not clipped)`, corners.every((v) => v !== false), `board ${Math.round(m.br.w)}x${Math.round(m.br.h)} corners=${JSON.stringify(corners)}`);
    console.log(`      (board is ${Math.round(m.br.w)}px wide)`);
    // On a 650px-tall laptop the board column also holds two player bars, a status row and the toolbar, so
    // ~330px is the most that can physically fit without clipping; elsewhere it should be comfortably larger.
    check(`7 ${tag}: board is a usable size`, m.br.w >= (w < 500 ? 280 : h < 700 ? 290 : 340), `board ${Math.round(m.br.w)}px`);
    check(`7 ${tag}: status badges do not sit on the board`, m.statusOverlap === false, JSON.stringify(m.statusRect));
    check(`7 ${tag}: video does not overlap the board`, !m.overlap);
    check(`7 ${tag}: no sideways scrolling`, m.hscroll <= 1, `overflow=${m.hscroll}px`);
    await openChatTab(p);
    const chat = await p.page.evaluate(() => {
      const input = document.querySelector('input[aria-label="Chat message"], form input[type="text"]');
      input.scrollIntoView({ block: 'center' });
      const b = input.getBoundingClientRect();
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return { onScreen: b.bottom <= innerHeight + 1 && b.top >= -1, hit: hit === input };
    });
    check(`7 ${tag}: chat input is reachable and not covered`, chat.onScreen && chat.hit, JSON.stringify(chat));
    await p.page.screenshot({ path: `tests/harness/classroom/shots/${layoutBase ? 'before' : 'after'}-${w}x${h}-${as}.png` }).catch(() => {});
    await p.context.close();
  }
}
await closeAll();

console.log('\n== Console / page errors ==');
check('8.1 no uncaught page errors in any session', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? `, ${failed.length} FAILED` : ''}`);
process.exit(failed.length ? 1 : 0);
