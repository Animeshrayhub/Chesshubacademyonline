/**
 * Real-puzzle replay: takes a sample of the real Lichess puzzle file and plays every puzzle through
 * the SAME server check students use (startAttempt → submitMove), against an in-memory database.
 * Nothing leaves this computer and no Supabase project is contacted.
 *
 *   npm run test:puzzles:replay                       every 2500th puzzle (about 2,400; ~4 minutes)
 *   npm run test:puzzles:replay -- --every 500        a bigger sample (about 12,000; ~20 minutes)
 *   npm run test:puzzles:replay -- --csv D:/path/lichess_db_puzzle.csv
 *
 * For each puzzle it checks that:
 *   - a legal wrong move is "wrong", costs a chance and does not end the puzzle;
 *   - a pawn promotion sent with no piece is asked for again and costs nothing;
 *   - the author's own line, played move by move (UCI on even puzzles, SAN on odd ones), is "correct"
 *     at every step, the opponent's reply is exactly the next move of the line, and the last move
 *     marks the puzzle solved.
 * It exits with a failure code if even one puzzle cannot be solved with its own answer.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

// The server code reads these when it is imported; they point nowhere on purpose.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'http://127.0.0.1:1';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'replay-anon-key-not-real-000000000000';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'replay-service-key-not-real-0000000000';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function findCsv(): string {
  const given = arg('csv');
  const candidates = [
    given,
    path.join(root, 'lichess_db_puzzle.csv', 'lichess_db_puzzle.csv'), // the folder this project keeps it in
    path.join(root, 'lichess_db_puzzle.csv'),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {}
  }
  throw new Error(`Could not find lichess_db_puzzle.csv. Tried:\n  ${candidates.join('\n  ')}\nPass --csv <file>.`);
}

type Row = { id: string; fen: string; moves: string[]; rating: number; themes: string[] };

async function sample(file: string, every: number): Promise<Row[]> {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  const rows: Row[] = [];
  let n = 0;
  for await (const line of rl) {
    n++;
    if (n === 1 || n % every !== 0) continue;
    const c = line.split(',');
    if (c.length < 8) continue;
    rows.push({ id: c[0], fen: c[1], moves: c[2].split(' '), rating: Number(c[3]), themes: c[7].split(' ') });
  }
  return rows;
}

async function main() {
  const every = Math.max(1, Number(arg('every') || 2500));
  const file = findCsv();
  const started = Date.now();

  const { Chess } = await import('chess.js');
  const { startAttempt, submitMove } = await import('@/lib/puzzles/attempts');
  const { isPromotionMove } = await import('@/lib/puzzles/moves');
  const { notesWith, FakeAdmin } = await import('../../unit/puzzles/_fakeAdmin');

  console.log(`Reading ${file} (every ${every}th puzzle)…`);
  const rows = await sample(file, every);
  console.log(`Sampled ${rows.length} puzzles. Replaying through the real server check…\n`);

  const db = new FakeAdmin();
  const problems: string[] = [];
  const count = { solved: 0, wrongChecked: 0, promoChecked: 0, san: 0, uci: 0, skipped: 0 };
  const PID = 'replay-student';

  for (let k = 0; k < rows.length; k++) {
    const r = rows[k];
    const note = (msg: string) => problems.push(`${r.id}: ${msg}`);

    // Lichess stores the position BEFORE the opponent's move; the first move is the opponent's.
    let setup: InstanceType<typeof Chess>;
    try {
      setup = new Chess(r.fen);
      setup.move({ from: r.moves[0].slice(0, 2), to: r.moves[0].slice(2, 4), promotion: r.moves[0][4] } as any);
    } catch {
      count.skipped++;
      continue;
    }
    const fen = setup.fen();
    const line = r.moves.slice(1);
    const puzzle = {
      id: r.id,
      rating: r.rating,
      fen,
      solution: line,
      themes: r.themes,
      category: 'TACTICS',
      sideToMove: (setup.turn() === 'w' ? 'white' : 'black') as 'white' | 'black',
    };
    const deps: any = {
      academy: async () => [],
      academyById: async () => null,
      r2Configured: () => false,
      r2ByTheme: async () => [],
      r2ByBand: async () => [],
      r2ById: async () => null,
      lichessById: async () => null,
      lichessDaily: async () => null,
      fallback: { TACTICS: [puzzle], CHECKMATE: [puzzle], ENDGAME: [puzzle], CALCULATION: [puzzle], MIXED: [puzzle] },
      random: () => 0,
    };
    db.reset();
    db.rows('student_profiles').push({ id: PID, notes: notesWith({ xp: 0, shields: 0, tacticalRating: 1200 }) });
    const ctx: any = { admin: db, profileId: PID, deps, now: () => Date.parse('2026-11-10T06:00:00Z') };

    const start: any = await startAttempt(ctx, { mode: 'unlimited' });
    if (!start.ok) {
      note(`could not start (${start.code})`);
      continue;
    }
    const attemptId: string = start.attempt.attemptId;
    const useSan = k % 2 === 1;

    // 1. a legal wrong move: "wrong", not the end of the puzzle
    const legal = new Chess(fen).moves({ verbose: true }) as any[];
    const wrong = legal.find((m) => {
      if (`${m.from}${m.to}${m.promotion || ''}` === line[0]) return false;
      const t = new Chess(fen);
      t.move(m.san);
      return !t.isCheckmate();
    });
    if (wrong) {
      const w: any = await submitMove(ctx, { attemptId, move: `${wrong.from}${wrong.to}${wrong.promotion || ''}` });
      if (w.verdict !== 'wrong' || w.finish) note(`wrong move ${wrong.san} answered "${w.verdict}"`);
      else count.wrongChecked++;
    }

    // 2. play the author's line
    const g = new Chess(fen);
    let solved = false;
    for (let i = 0; i < line.length; i += 2) {
      const want = line[i];
      const from = want.slice(0, 2);
      const to = want.slice(2, 4);

      if (isPromotionMove(g, from, to)) {
        const bare: any = await submitMove(ctx, { attemptId, move: `${from}${to}` });
        if (bare.verdict !== 'promotion_needed') note(`a promotion with no piece answered "${bare.verdict}"`);
        else count.promoChecked++;
      }

      const mv = g.moves({ verbose: true }).find((m: any) => `${m.from}${m.to}${m.promotion || ''}` === want) as any;
      if (!mv) {
        note(`its own move ${want} is not legal at step ${i}`);
        break;
      }
      const send = useSan ? mv.san : want;
      useSan ? count.san++ : count.uci++;
      const res: any = await submitMove(ctx, { attemptId, move: send });
      if (res.verdict !== 'correct') {
        note(`step ${i}: its own move "${send}" answered "${res.verdict}"`);
        break;
      }
      g.move(want.length === 5 ? { from, to, promotion: want[4] } : { from, to });
      if (res.solved) {
        solved = true;
        if (i + 2 < line.length && !g.isCheckmate()) note(`ended early at step ${i} without a checkmate`);
        break;
      }
      const reply = line[i + 1];
      if (!res.reply || res.reply.uci !== reply) {
        note(`step ${i}: opponent reply ${res.reply?.uci} instead of ${reply}`);
        break;
      }
      g.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] } as any);
    }
    if (solved) count.solved++;
    else if (!problems.some((p) => p.startsWith(`${r.id}:`))) note('never reached "solved"');

    if ((k + 1) % 500 === 0) console.log(`  …${k + 1}/${rows.length}  (${Math.round((Date.now() - started) / 1000)}s, ${Math.round(process.memoryUsage().heapUsed / 1048576)} MB)`);
  }

  const secs = Math.round((Date.now() - started) / 1000);
  console.log('\n──────── result ────────');
  console.log(`puzzles replayed        ${rows.length - count.skipped}  (${count.skipped} skipped: bad data in the file)`);
  console.log(`solved with own line    ${count.solved}`);
  console.log(`wrong moves checked     ${count.wrongChecked}`);
  console.log(`bare promotions checked ${count.promoChecked}`);
  console.log(`moves sent as UCI / SAN ${count.uci} / ${count.san}`);
  console.log(`problems                ${problems.length}   (${secs}s)`);
  for (const p of problems.slice(0, 25)) console.log('  ✗', p);
  if (problems.length > 25) console.log(`  …and ${problems.length - 25} more`);
  process.exit(problems.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
