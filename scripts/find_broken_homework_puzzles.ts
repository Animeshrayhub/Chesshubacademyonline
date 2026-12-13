/**
 * READ-ONLY. Lists homework puzzles whose saved solution is not a legal line from the saved
 * position — the kind a student can never solve. It SELECTs rows and prints a report. It never
 * inserts, updates or deletes anything, and it does not send student data anywhere.
 *
 * It was written for you to run yourself, when you choose:
 *
 *   npm run check:homework-puzzles
 *   npm run check:homework-puzzles -- --json broken-homework-puzzles.json
 *
 * It reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local, so it talks to
 * whichever Supabase project that file points at.
 */
import fs from 'node:fs';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { auditHomeworkSolutions, type PuzzleRowForAudit } from '../src/lib/homework/solutionAudit';

dotenv.config({ path: '.env.local' });

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local');
    process.exit(2);
  }
  const host = new URL(url).host;
  console.log(`Reading homework_puzzles from ${host} (read-only)…`);

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const rows: PuzzleRowForAudit[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('homework_puzzles')
      .select('id, title, fen, solution, theme')
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) {
      console.error('Could not read homework_puzzles:', error.message);
      process.exit(2);
    }
    rows.push(...((data as PuzzleRowForAudit[]) ?? []));
    if (!data || data.length < PAGE) break;
  }

  const audit = auditHomeworkSolutions(rows);
  console.log(`\nchecked ${audit.checked} puzzles`);
  console.log(`  solvable                    ${audit.ok}`);
  console.log(`  of those, not plain UCI     ${audit.notPlainUci}   (they work; saving them once would tidy them)`);
  console.log(`  BROKEN — cannot be solved   ${audit.broken.length}`);
  for (const b of audit.broken) console.log(`    ✗ ${b.id}  "${b.title}"  — ${b.reason}`);

  const out = process.argv.indexOf('--json');
  if (out >= 0 && process.argv[out + 1]) {
    fs.writeFileSync(process.argv[out + 1], JSON.stringify(audit, null, 2));
    console.log(`\nSaved the report to ${process.argv[out + 1]}`);
  }
  process.exit(audit.broken.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
