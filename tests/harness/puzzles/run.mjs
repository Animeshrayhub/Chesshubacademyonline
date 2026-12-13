/**
 * Browser scenarios for the student puzzle screen, against the local harness server: the REAL
 * StudentPuzzleTrainer in real Chromium, the REAL /api/puzzles routes and engine, an in-memory
 * database. Exit code is non-zero if any check fails.
 *
 *   npm run test:puzzles
 */
import { chromium } from '@playwright/test';

const B = process.env.HARNESS_URL || 'http://127.0.0.1:4320';
const results = [];
const pageErrors = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? '  -> ' + String(detail).slice(0, 300) : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
const state = async () => (await fetch(`${B}/ctl/state`)).json();
const reset = (body) => post('/ctl/reset', body);

const browser = await chromium.launch();

async function openPage(viewport = { width: 1280, height: 1000 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${B}/`);
  await page.waitForSelector('[data-square="e1"]', { timeout: 20000 });
  return { page, context };
}
const bodyText = (page) => page.locator('body').innerText();
async function waitText(page, re, timeout = 8000) {
  try {
    await page.waitForFunction((src) => new RegExp(src, 'i').test(document.body.innerText), re.source, { timeout });
    return true;
  } catch {
    return false;
  }
}
async function typeMove(page, mv) {
  const input = page.locator('input[placeholder^="Play on board"]');
  await input.fill(mv);
  await input.press('Enter');
}
const apiLog = (page) => page.evaluate(() => window.__api);
/** The server keeps the day's puzzle for a few minutes, so ask Random Practice for a specific one. */
async function openPuzzle(page, id) {
  await page.locator('button:has-text("Random Practice")').click();
  await page.waitForFunction((pid) => new RegExp('Puzzle ID:\\s*' + pid).test(document.body.innerText), id, { timeout: 15000 });
}
const shown = (loc) => loc.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
const hidden = (loc) => loc.waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false);
/** Wait until the board shows a given piece placement (first FEN field) — proves what the student sees. */
async function boardHas(page, square, pieceHint) {
  try {
    await page.waitForFunction(([sq, hint]) => {
      const el = document.querySelector(`[data-square="${sq}"]`);
      return !!el && (hint === null ? !el.querySelector('[data-piece]') && !el.querySelector('svg') : !!el.querySelector('[data-piece], svg'));
    }, [square, pieceHint], { timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== A. A normal puzzle: the browser never gets the answer; the server decides ==');
{
  await reset({ pool: 'single' });
  const { page, context } = await openPage();
  check('A1 a puzzle loads (Daily Challenge) and shows the number of chances', await waitText(page, /6 chances remaining/));

  const log0 = await apiLog(page);
  const start = log0.find((l) => l.body?.action === 'start');
  check('A2 the "start" answer contains a puzzle and NO solution', !!start && start.response.includes('"attempt"') && !start.response.includes('solution') && !start.response.includes('e1e8'), start?.response);

  // a wrong move (legal, but not the answer): the board takes it back and a chance is used
  await typeMove(page, 'e1e7');
  check('A3 a wrong move uses a chance (5 left) and the board is taken back', (await waitText(page, /5 chances remaining/)) && (await boardHas(page, 'e1', true)));
  const sWrong = await state();
  check('A4 a wrong move changes nothing in the student\'s rating yet', sWrong.stats.tacticalRating === 1200 && sWrong.stats.activeAttempt?.wrongMoves === 1, JSON.stringify(sWrong.stats.activeAttempt));

  // the right move, by clicking squares on the real board
  await page.locator('[data-square="e1"]').click();
  await page.locator('[data-square="e8"]').click();
  check('A5 the right move solves it and shows the server\'s rating/XP result', await waitText(page, /PUZZLE SOLVED.*⭐.*XP/));
  const sDone = await state();
  const row = sDone.results[0];
  check('A6 server: rating went UP (reduced reward: one mistake), XP 7, one puzzle solved', sDone.stats.tacticalRating > 1200 && sDone.stats.xp === 7 && sDone.stats.puzzlesSolved === 1, JSON.stringify({ r: sDone.stats.tacticalRating, xp: sDone.stats.xp }));
  check('A7 server: a result row was saved (2 attempts) and the open attempt is cleared', sDone.results.length === 1 && row.solved === true && row.attempts === 2 && sDone.stats.activeAttempt === null, JSON.stringify(row));
  check('A8 the server recorded the activity itself (daily puzzle, solved)', sDone.activities.length === 1 && sDone.activities[0].activity_type === 'DAILY_PUZZLE' && sDone.activities[0].result === 'SOLVED', JSON.stringify(sDone.activities));

  const afterLog = await apiLog(page);
  const stillNoSolution = afterLog.filter((l) => l.body?.action === 'start' || l.body?.action === 'move').filter((l) => !l.response.includes('"finish"')).every((l) => !l.response.includes('"solution"'));
  check('A9 no answer the browser got BEFORE the puzzle ended contained the solution', stillNoSolution);

  // the old "I solved it" claim no longer pays out
  const claim = await (await post('/api/puzzles/result', { puzzleId: 'zzz', puzzleSource: 'lichess', puzzleRating: 3000, solved: true, attempts: 1, hintsUsed: 0 })).json();
  const sClaim = await state();
  check('A10 the old "I solved it" request is refused any reward and changes nothing', claim.verified === false && claim.xpGain === 0 && claim.ratingDelta === 0 && sClaim.stats.xp === 7 && sClaim.results.length === 1, JSON.stringify(claim));
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== B. Refreshing the page does not reset the mistakes already made ==');
{
  await reset({ pool: 'single' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await typeMove(page, 'e1e7');
  await waitText(page, /5 chances remaining/);
  const before = (await state()).stats.activeAttempt;
  await page.reload();
  await page.waitForSelector('[data-square="e1"]');
  check('B1 after a refresh the same puzzle is back with 5 chances (not 6)', await waitText(page, /5 chances remaining/), (await bodyText(page)).slice(0, 200));
  const after = (await state()).stats.activeAttempt;
  check('B2 it is the SAME attempt — no new puzzle was started', !!before && !!after && before.id === after.id && after.wrongMoves === 1, JSON.stringify({ before: before?.id, after: after?.id }));
  const log = await apiLog(page);
  check('B3 the page asked to resume before starting anything', log[0]?.body?.action === 'resume' && !log.some((l) => l.body?.action === 'start'), JSON.stringify(log.map((l) => l.body?.action)));
  await typeMove(page, 'e1e8');
  check('B4 finishing it after the refresh works', await waitText(page, /PUZZLE SOLVED/));
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== C. Hints cost reward, and never give the move ==');
{
  await reset({ pool: 'single' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await page.locator('button:has-text("AI Hint")').click();
  check('C1 the coach clue appears', await waitText(page, /AI Coach Clue/));
  check('C2 the clue does not name the move', !/e1e8|Re8/i.test(await bodyText(page)));
  await typeMove(page, 'e1e8');
  await waitText(page, /PUZZLE SOLVED/);
  const s = await state();
  check('C3 solving after a hint gives the reduced reward (7 XP, "reduced" shown)', s.stats.xp === 7 && /reduced/i.test(await bodyText(page)), `xp=${s.stats.xp}`);
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== D/E. Giving up, then reviewing the mistake on two different days ==');
{
  await reset({ pool: 'single' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await page.locator('button:has-text("Give Up")').first().click();
  await page.locator('button:has-text("Confirm Give Up")').click();
  check('D1 give-up shows the result and the solution replays', await waitText(page, /Gave up/));
  const sFail = await state();
  check('D2 server: rating dropped, the puzzle is on the review list, no XP', sFail.stats.tacticalRating < 1200 && JSON.stringify(sFail.stats.reviewMistakes) === '["m1"]' && sFail.stats.xp === 0, JSON.stringify(sFail.stats.reviewMistakes));
  check('D3 the tab shows how many mistakes are waiting', await waitText(page, /Review Mistakes \(1\)/));
  const ratingAfterFail = sFail.stats.tacticalRating;
  await sleep(4500); // let the replay finish

  await page.locator('button:has-text("Review Mistakes")').first().click();
  check('E1 Review Mistakes loads that same puzzle', await waitText(page, /6 chances remaining/));
  await typeMove(page, 'e1e8');
  check('E2 solving it in review gives small XP and says to come back another day', await waitText(page, /Review solved! \+3 XP/));
  const sRev1 = await state();
  check('E3 review never changes the rating, and the puzzle stays on the list', sRev1.stats.tacticalRating === ratingAfterFail && sRev1.stats.reviewMistakes.length === 1, JSON.stringify(sRev1.stats.reviewMistakes));

  await post('/ctl/clock', { iso: '2026-11-11T06:00:00Z' }); // the next day
  await page.locator('button:has-text("Next Puzzle")').click();
  check('E4 next day: the same mistake comes back', await waitText(page, /6 chances remaining/));
  await typeMove(page, 'e1e8');
  check('E5 the second solve on a DIFFERENT day clears it from the list', await waitText(page, /cleared from your list/));
  const sRev2 = await state();
  check('E6 server: the review list is now empty and rating is still untouched', sRev2.stats.reviewMistakes.length === 0 && sRev2.stats.tacticalRating === ratingAfterFail, JSON.stringify(sRev2.stats.reviewMistakes));
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== F. Running out of puzzles says so clearly (no silent repeats) ==');
{
  await reset({ pool: 'single' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await page.locator('button:has-text("Random Practice")').click();
  check('F1 Random Practice serves the one puzzle', await waitText(page, /6 chances remaining/));
  await typeMove(page, 'e1e8');
  await waitText(page, /PUZZLE SOLVED/);
  await page.locator('button:has-text("Next Puzzle")').click();
  check('F2 the next request says every puzzle was solved — it does not repeat', await waitText(page, /solved every puzzle/));
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== G. A database hiccup while saving: nothing is lost or counted twice ==');
{
  await reset({ pool: 'single' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await post('/ctl/db', { historyDown: true });
  await typeMove(page, 'e1e8');
  check('G1 the student is told the result is not saved yet', await waitText(page, /couldn.t be saved yet/, 20000), (await bodyText(page)).slice(0, 300));
  const sDown = await state();
  check('G2 nothing was awarded while the history could not be read', sDown.stats.xp === 0 && sDown.stats.puzzlesSolved === 0 && sDown.stats.activeAttempt?.finished === 'solved', JSON.stringify(sDown.stats.activeAttempt?.finished));
  await post('/ctl/db', { historyDown: false });
  await page.reload();
  await page.waitForSelector('[data-square="e1"]');
  await sleep(1500);
  const sUp = await state();
  check('G3 after the refresh the result is saved — once', sUp.stats.xp === 10 && sUp.stats.puzzlesSolved === 1 && sUp.results.length === 1 && sUp.stats.activeAttempt === null, JSON.stringify({ xp: sUp.stats.xp, rows: sUp.results.length }));
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== H. A phone-sized screen ==');
{
  await reset({ pool: 'single' });
  const { page, context } = await openPage({ width: 390, height: 844 });
  await waitText(page, /6 chances remaining/);
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, b: document.querySelector('[data-square="a1"]')?.getBoundingClientRect() }));
  check('H1 no sideways scrolling at 390px wide', m.sw <= m.iw + 1, JSON.stringify({ sw: m.sw, iw: m.iw }));
  check('H2 the board is fully on screen', !!m.b && m.b.left >= 0 && m.b.right <= m.iw + 1, JSON.stringify(m.b));
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== I. A pawn reaching the last rank: the student picks the piece ==');
{
  await reset({ pool: 'promo' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await openPuzzle(page, 'kp');
  const moves = async () => (await apiLog(page)).filter((l) => l.body?.action === 'move');
  const picker = page.locator('[data-testid="promotion-picker"]');

  await page.locator('[data-square="e7"]').click();
  await page.locator('[data-square="e8"]').click();
  check('I1 reaching the last rank opens "Promote to…" with all four pieces', (await shown(picker)) && (await page.locator('[data-testid^="promote-"]').count()) === 4);
  check('I2 nothing was sent to the server yet', (await moves()).length === 0);

  await page.keyboard.press('Escape');
  check('I3 Escape closes it and still sends nothing', (await hidden(picker)) && (await moves()).length === 0 && (await state()).stats.activeAttempt?.wrongMoves === 0);

  await page.locator('[data-square="e7"]').click();
  await page.locator('[data-square="e8"]').click();
  await page.locator('[data-testid="promote-q"]').click();
  check('I4 choosing a queen sends e7e8q and it is a wrong move (this one needs a knight)', (await waitText(page, /5 chances remaining/)) && (await moves())[0]?.body?.move === 'e7e8q', JSON.stringify((await moves()).map((m) => m.body?.move)));
  check('I5 the pawn is back on e7 after the wrong piece', await boardHas(page, 'e7', true));

  await page.locator('[data-square="e7"]').click();
  await page.locator('[data-square="e8"]').click();
  await page.locator('[data-testid="promote-n"]').click();
  check('I6 choosing the knight solves it', await waitText(page, /PUZZLE SOLVED/));
  check('I7 the server was sent e7e8n', (await moves()).map((m) => m.body?.move).includes('e7e8n'));

  // typing the move without a piece also asks for the piece instead of guessing a queen
  await reset({ pool: 'promo' });
  await page.reload();
  await page.waitForSelector('[data-square="e1"]');
  await waitText(page, /6 chances remaining/);
  await openPuzzle(page, 'kp');
  const before = (await moves()).length;
  await typeMove(page, 'e7e8');
  check('I8 typing "e7e8" with no piece opens the picker too, and sends nothing', (await shown(picker)) && (await moves()).length === before);
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== J. The board is locked until the opponent\'s reply is drawn ==');
{
  await reset({ pool: 'comboOnly' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await openPuzzle(page, 'combo');
  const setInput = (mv) => page.evaluate((m) => {
    const input = document.querySelector('input[placeholder^="Play on board"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, m);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, mv);
  const enter = () => page.evaluate(() => {
    document.querySelector('input[placeholder^="Play on board"]').form.requestSubmit(); // same as pressing Enter / Submit
  });
  const moveCalls = async () => (await apiLog(page)).filter((l) => l.body?.action === 'move').length;

  await typeMove(page, 'c4f7'); // correct; the opponent's reply is drawn 0.4 s later
  await page.waitForFunction(() => window.__api.some((l) => l.body?.action === 'move' && l.response)); // answer received
  await setInput('f3e5'); // the next move, right away — inside the 0.4 s gap
  await enter();
  await sleep(150);
  check('J1 a move made in the gap is NOT sent (board still locked)', (await moveCalls()) === 1, 'move calls: ' + (await moveCalls()));
  check('J2 and no false "not legal" message appears', !/not legal/i.test(await bodyText(page)));

  check('J3 the opponent\'s reply is then drawn (king leaves e8)', await boardHas(page, 'e8', null));
  await sleep(100);
  await typeMove(page, 'f3e5');
  const two = await page.waitForFunction(() => window.__api.filter((l) => l.body?.action === 'move' && l.response).length === 2, null, { timeout: 5000 }).then(() => true, () => false);
  check('J4 once the reply is on the board, the next move is accepted (step 4 reached)', two && (await state()).stats.activeAttempt?.step === 4, 'move calls: ' + (await moveCalls()));
  check('J5 no mistake was counted for any of it', (await state()).stats.activeAttempt?.wrongMoves === 0);
  await context.close();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════
console.log('\n== K. A checkmate ends the puzzle at once, even when the planned line is longer ==');
{
  await reset({ pool: 'slowmate' });
  const { page, context } = await openPage();
  await waitText(page, /6 chances remaining/);
  await openPuzzle(page, 'sm');
  await typeMove(page, 'e1e8'); // mate in one; the planned line starts with a quiet rook move
  check('K1 the mating move solves it at once', await waitText(page, /PUZZLE SOLVED/));
  const s = await state();
  check('K2 server: solved, no chance lost, one result saved', s.results.length === 1 && s.results[0].solved === true && s.results[0].attempts === 1 && s.stats.activeAttempt === null, JSON.stringify(s.results[0]));
  await context.close();
}

console.log('\n== Console / page errors ==');
check('no uncaught page errors during any scenario', pageErrors.length === 0, pageErrors.join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
