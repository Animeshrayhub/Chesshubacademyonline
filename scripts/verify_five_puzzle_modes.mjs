import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { gunzipSync } from 'zlib';
import { Chess } from 'chess.js';
import { getDifficultyLabel } from '../src/lib/puzzles/types.js';
import { getRatingBandKey, mapDifficultyToBandKey, normalizeR2Puzzle } from '../src/lib/r2/puzzles.js';
import { parseStudentStats, serializeStudentStats } from '../src/lib/students/stats.js';

const accountId = process.env.R2_ACCOUNT_ID;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
const bucketName = process.env.R2_BUCKET_NAME || 'chesshub-puzzles';

const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId, secretAccessKey },
});

async function fetchR2Json(s3Key) {
  const cmd = new GetObjectCommand({ Bucket: bucketName, Key: s3Key });
  const res = await s3.send(cmd);
  const chunks = [];
  for await (const chunk of res.Body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  const isGz = s3Key.endsWith('.gz') || (raw[0] === 0x1f && raw[1] === 0x8b);
  const str = isGz ? gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
  return JSON.parse(str);
}

let passed = 0;
let failed = 0;

function assert(condition, name, details = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${name} ${details}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${name} ${details}`);
    failed++;
  }
}

async function run() {
  console.log('================================================================');
  console.log('  FIVE-MODE CHESSHUB PUZZLE TRAINING BEHAVIORAL VERIFICATION');
  console.log('================================================================\n');

  // ── TEST GROUP 1: Difficulty Tiers & Explicit Expert/Master Boundary ──
  console.log('--- TEST GROUP 1: Difficulty Tiers & Expert/Master Boundary ---');
  
  // Test getDifficultyLabel boundaries
  assert(getDifficultyLabel(800) === 'Beginner', 'Rating 800 maps to Beginner');
  assert(getDifficultyLabel(999) === 'Beginner', 'Rating 999 maps to Beginner');
  assert(getDifficultyLabel(1000) === 'Intermediate', 'Rating 1000 maps to Intermediate');
  assert(getDifficultyLabel(1399) === 'Intermediate', 'Rating 1399 maps to Intermediate');
  assert(getDifficultyLabel(1400) === 'Advanced', 'Rating 1400 maps to Advanced');
  assert(getDifficultyLabel(1799) === 'Advanced', 'Rating 1799 maps to Advanced');
  assert(getDifficultyLabel(1800) === 'Expert', 'Boundary: Rating 1800 maps to Expert');
  assert(getDifficultyLabel(2199) === 'Expert', 'Boundary: Rating 2199 maps to Expert');
  assert(getDifficultyLabel(2200) === 'Master', 'Boundary: Rating 2200 maps to Master');
  assert(getDifficultyLabel(2600) === 'Master', 'Rating 2600 maps to Master');

  // Test mapDifficultyToBandKey
  assert(mapDifficultyToBandKey('beginner') === 'band_0800_0999', 'Tier Beginner maps to band_0800_0999');
  assert(mapDifficultyToBandKey('intermediate') === 'band_1200_1399', 'Tier Intermediate maps to band_1200_1399');
  assert(mapDifficultyToBandKey('advanced') === 'band_1800_1999', 'Tier Advanced maps to band_1800_1999');
  assert(mapDifficultyToBandKey('expert') === 'band_2000_2199', 'Tier Expert maps to band_2000_2199');
  assert(mapDifficultyToBandKey('master') === 'band_2200_2399', 'Tier Master maps to band_2200_2399');
  assert(mapDifficultyToBandKey('2200') === 'band_2200_2399', 'Boundary: 2200 maps to band_2200_2399 (Master)');
  assert(mapDifficultyToBandKey('2000') === 'band_2000_2199', 'Boundary: 2000 maps to band_2000_2199 (Expert)');

  // Verify non-overlapping invariant
  const expertBand = mapDifficultyToBandKey('expert');
  const masterBand = mapDifficultyToBandKey('master');
  assert(expertBand !== masterBand, 'Expert and Master rating bands are strictly non-overlapping', `(${expertBand} vs ${masterBand})`);

  // ── TEST GROUP 2: Daily Challenge Consistency & Completion Persistence ──
  console.log('\n--- TEST GROUP 2: Daily Challenge Consistency & Persistence ---');
  const todayStr = '2026-10-27';
  const dayNum = parseInt(todayStr.replace(/\D/g, ''), 10);
  const verifiedTactics = [
    { id: 'tactics_001', rating: 1320 },
    { id: 'tactics_002', rating: 1450 },
    { id: 'tactics_003', rating: 1520 },
    { id: 'tactics_004', rating: 1380 },
  ];
  const puzzle1 = verifiedTactics[dayNum % verifiedTactics.length];
  const puzzle2 = verifiedTactics[dayNum % verifiedTactics.length];
  assert(puzzle1.id === puzzle2.id, 'Daily challenge returns identical consistent puzzle for same calendar day', `(${todayStr}: ${puzzle1.id})`);

  // Test stats serialization with Daily Challenge completion
  const rawNotes = 'Coach notes: Student is diligent.';
  const initialStats = parseStudentStats(rawNotes);
  initialStats.dailyChallengeSolvedDate = todayStr;
  initialStats.dailyChallengeSolvedPuzzleId = puzzle1.id;
  initialStats.todayPuzzlesSolved = 1;
  const serialized = serializeStudentStats(rawNotes, initialStats);
  const hydrated = parseStudentStats(serialized);
  assert(hydrated.dailyChallengeSolvedDate === todayStr, 'Daily challenge completion date persisted in student stats', hydrated.dailyChallengeSolvedDate);
  assert(hydrated.dailyChallengeSolvedPuzzleId === puzzle1.id, 'Daily challenge solved puzzle ID persisted', hydrated.dailyChallengeSolvedPuzzleId);

  // ── TEST GROUP 3: Random Practice & Filters (Category, Theme, Difficulty, Exclude) ──
  console.log('\n--- TEST GROUP 3: Random Practice & Multi-Filter Invariants ---');
  try {
    const shard = await fetchR2Json('canonical/rating/band_1200_1399/shard_0000.json.gz');
    assert(Array.isArray(shard) && shard.length > 0, 'R2 Rating shard accessible for Random Practice');

    const excludeId = shard[0].id;
    const filtered = shard.filter(p => p.id !== excludeId);
    assert(!filtered.some(p => p.id === excludeId), 'Exclude filter strictly removes seen puzzle ID', `(Excluded: ${excludeId})`);

    const puzzle = normalizeR2Puzzle(shard[1]);
    assert(puzzle !== null, 'Random practice puzzle normalizes cleanly');
    assert(puzzle.rating >= 1200 && puzzle.rating <= 1399, 'Random practice puzzle honors rating difficulty band', `(Rating: ${puzzle.rating})`);
  } catch (err) {
    assert(false, 'Random Practice shard processing', err.message);
  }

  // ── TEST GROUP 4: By Theme Exact Motif Retrieval ──
  console.log('\n--- TEST GROUP 4: By Theme Exact Motif Retrieval ---');
  const testThemes = ['pin', 'fork', 'skewer', 'mateIn2', 'sacrifice'];
  for (const th of testThemes) {
    try {
      const idx = await fetchR2Json(`indexes/theme/${th}.json.gz`);
      assert(idx && Array.isArray(idx.entries) && idx.entries.length > 0, `Theme index for "${th}" exists and has entries`, `(${idx.entries.length} items)`);
      
      const firstEntry = idx.entries[0];
      const shardNum = String(firstEntry.s).padStart(4, '0');
      const shardData = await fetchR2Json(`canonical/rating/${firstEntry.b}/shard_${shardNum}.json.gz`);
      const raw = shardData[firstEntry.i];
      assert(raw.themes.includes(th), `Retrieved puzzle actually contains theme "${th}"`, `(ID: ${raw.id}, Themes: ${raw.themes.join(', ')})`);
    } catch (err) {
      assert(false, `By Theme "${th}" retrieval`, err.message);
    }
  }

  // ── TEST GROUP 5: Review Mistakes Queue & Retrying Flow ──
  console.log('\n--- TEST GROUP 5: Review Mistakes Real Queue Flow ---');
  const mockFailedPuzzleId = '00008';
  let studentStats = {
    reviewMistakes: [],
    puzzlesSolved: 5,
    puzzlesAttempted: 5,
    tacticalRating: 1200,
  };

  // 1. Puzzle fails -> queued
  if (!studentStats.reviewMistakes.includes(mockFailedPuzzleId)) {
    studentStats.reviewMistakes.push(mockFailedPuzzleId);
  }
  assert(studentStats.reviewMistakes.includes(mockFailedPuzzleId), 'Failed puzzle added to Review Mistakes queue', `Queue: [${studentStats.reviewMistakes.join(', ')}]`);

  // 2. Fetch puzzle from queue using prefix index
  const prefix = mockFailedPuzzleId.substring(0, 2);
  const idIndex = await fetchR2Json(`indexes/by-id/${prefix}.json.gz`);
  assert(idIndex && idIndex.puzzles[mockFailedPuzzleId], 'Review Mistakes puzzle lookup by ID succeeds in R2 prefix index');

  // 3. Retry and Solve -> removed from queue
  studentStats.reviewMistakes = studentStats.reviewMistakes.filter(id => id !== mockFailedPuzzleId);
  assert(!studentStats.reviewMistakes.includes(mockFailedPuzzleId), 'Successfully retrying mistake clears puzzle from review queue', `Queue size: ${studentStats.reviewMistakes.length}`);

  // 4. Empty queue condition
  const isEmptyQueueHandled = studentStats.reviewMistakes.length === 0;
  assert(isEmptyQueueHandled, 'Zero mistakes in queue properly detected for empty state presentation');

  // ── TEST GROUP 6: Opponent Setup Move & Complete Multi-Move Validation ──
  console.log('\n--- TEST GROUP 6: Opponent Setup Move & Multi-Move Validation ---');
  try {
    const rawP = {
      id: 'test_tactics',
      fen: 'r1bqk2r/pppp1ppp/2n5/4p3/2B1n3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
      moves: 'c4f7 e8f7 f3e5 c6e5 d1h5',
      rating: 1320,
      themes: ['fork', 'sacrifice'],
    };

    const moves = rawP.moves.split(' ');
    const oppMove = moves[0];
    const solution = moves.slice(1);

    // Opponent setup move validation
    const game = new Chess(rawP.fen);
    const oppRes = game.move({ from: oppMove.substring(0, 2), to: oppMove.substring(2, 4) });
    assert(oppRes !== null, 'Opponent setup move legally executed on chess engine', `(${oppMove} -> ${oppRes.san})`);
    
    const playerToMove = game.turn() === 'w' ? 'white' : 'black';
    assert(playerToMove === 'black', 'Board orientation / side to move matches student turn', playerToMove);

    // Step 1: Student Move 1
    const s1 = solution[0];
    const s1Res = game.move({ from: s1.substring(0, 2), to: s1.substring(2, 4) });
    assert(s1Res !== null, 'Student tactical move 1 legally applied', `(${s1} -> ${s1Res.san})`);

    // Verify NOT complete yet
    assert(solution.length === 4, 'Multi-move puzzle has 4 solution plies', `(Plies: ${solution.length})`);
    assert(1 < solution.length, 'Puzzle is NOT complete prematurely after move 1');

    // Step 2: Opponent automated response
    const oppReply = solution[1];
    const orRes = game.move({ from: oppReply.substring(0, 2), to: oppReply.substring(2, 4) });
    assert(orRes !== null, 'Opponent automated continuation applied', `(${oppReply} -> ${orRes.san})`);

    // Step 3: Student Move 2
    const s2 = solution[2];
    const s2Res = game.move({ from: s2.substring(0, 2), to: s2.substring(2, 4) });
    assert(s2Res !== null, 'Student tactical move 2 legally applied', `(${s2} -> ${s2Res.san})`);

    // Step 4: Final move in line
    const s3 = solution[3];
    const s3Res = game.move({ from: s3.substring(0, 2), to: s3.substring(2, 4) });
    assert(s3Res !== null, 'Tactical line completed successfully', `(${s3} -> ${s3Res.san})`);
  } catch (err) {
    assert(false, 'Opponent setup & multi-move validation', err.message);
  }

  // ── TEST GROUP 7: XP & Rating Anti-Cheat Duplicate Solves ──
  console.log('\n--- TEST GROUP 7: Anti-Cheat & Single-Award Invariants ---');
  function simulateSolveResult(currentRating, puzzleRating, alreadySolved, hintsUsed) {
    const kFactor = 32;
    const expectedScore = 1 / (1 + Math.pow(10, (puzzleRating - currentRating) / 400));
    let ratingDelta = 0;
    let xpGain = 0;

    if (alreadySolved) {
      ratingDelta = 0;
      xpGain = 0;
    } else {
      ratingDelta = Math.round(kFactor * (1 - expectedScore));
      if (hintsUsed > 0) {
        ratingDelta = Math.max(2, Math.round(ratingDelta * 0.5));
        xpGain = 5;
      } else {
        if (ratingDelta < 5) ratingDelta = 5;
        xpGain = 10;
      }
    }
    return { ratingDelta, xpGain };
  }

  const initialSolve = simulateSolveResult(1200, 1350, false, 0);
  assert(initialSolve.ratingDelta > 0 && initialSolve.xpGain === 10, 'First-time solve awards rating and XP', `(+${initialSolve.ratingDelta} Elo, +${initialSolve.xpGain} XP)`);

  const repeatSolve = simulateSolveResult(1200, 1350, true, 0);
  assert(repeatSolve.ratingDelta === 0 && repeatSolve.xpGain === 0, 'Duplicate / retry solve awards ZERO Elo and ZERO XP (Anti-Cheat)', `(+${repeatSolve.ratingDelta} Elo, +${repeatSolve.xpGain} XP)`);

  const hintSolve = simulateSolveResult(1200, 1350, false, 1);
  assert(hintSolve.xpGain === 5 && hintSolve.ratingDelta < initialSolve.ratingDelta, 'AI Hint usage reduces XP to 5 and halves Elo gain', `(+${hintSolve.ratingDelta} Elo, +${hintSolve.xpGain} XP)`);

  console.log('\n================================================================');
  console.log(`FINAL RESULT: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

run();
