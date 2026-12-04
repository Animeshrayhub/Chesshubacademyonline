import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/supabase/auth';
import { Chess } from 'chess.js';
import { getPuzzleBank } from '@/lib/puzzles/puzzleBankService';
import { VERIFIED_CATEGORY_PUZZLES } from '@/lib/puzzles/fallbackPool';
import {
  isR2Configured,
  getPuzzleById,
  getPuzzlesByTheme,
  getPuzzlesByRatingBand,
  getRatingBandKey,
} from '@/lib/r2/puzzles';

export const dynamic = 'force-dynamic';

export interface LichessPuzzleResponse {
  id: string;
  rating: number;
  fen: string;
  solution: string[];
  themes: string[];
  sideToMove: 'white' | 'black';
  initialPly?: number;
  category: string;
  source?: 'ACADEMY' | 'LICHESS';
  title?: string;
  hint1?: string;
  explanation?: string;
  opponentMove?: { from: string; to: string; san?: string };
}

// The hard-coded fallback puzzles now live in one shared module (see fallbackPool.ts).

/**
 * GET /api/puzzles/lichess (legacy contract).
 *
 * Lichess puzzles are public data, but the ACADEMY bank is the academy's own curated content.
 * This endpoint used to hand any visitor — signed in or not — every Academy solution (and walking
 * `?index=` listed the whole bank). Academy puzzles now require a signed-in user and are sent
 * WITHOUT their solution; practising them goes through the server-checked flow
 * (POST /api/puzzles/attempt), which keeps the solution on the server.
 */
export async function GET(req: Request) {
  const res = await legacyGet(req);
  try {
    const data = await res.clone().json();
    if (data?.puzzle?.source === 'ACADEMY') {
      const user = await getCurrentUser();
      if (!user) {
        return NextResponse.json({ success: false, error: 'Please sign in.' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
      }
      return NextResponse.json(
        { ...data, puzzle: { ...data.puzzle, solution: [], solutionWithheld: true } },
        { status: res.status, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
  } catch {
    // not JSON — return as is
  }
  return res;
}

async function legacyGet(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const type = searchParams.get('type') || '';
    const category = (searchParams.get('category') || 'MIXED').toUpperCase();
    const explicitTheme = searchParams.get('theme') || '';
    const indexStr = searchParams.get('index') || '0';
    const index = parseInt(indexStr, 10) || 0;
    const targetRatingStr = searchParams.get('rating');
    const targetRating = targetRatingStr ? parseInt(targetRatingStr, 10) : undefined;
    const requestedPuzzleId = searchParams.get('puzzleId');
    const excludeRaw = searchParams.get('exclude') || '';
    const excludeIds = excludeRaw ? excludeRaw.split(',') : [];

    // 0. Specific puzzle lookup (e.g. for "Review Mistakes" queue)
    if (requestedPuzzleId) {
      if (isR2Configured()) {
        try {
          const r2Puzzle = await getPuzzleById(requestedPuzzleId);
          if (r2Puzzle) {
            return NextResponse.json({
              success: true,
              puzzle: {
                id: r2Puzzle.id,
                rating: r2Puzzle.rating,
                fen: r2Puzzle.initialFen,
                solution: r2Puzzle.solution,
                themes: r2Puzzle.themes,
                category: r2Puzzle.difficulty || category,
                sideToMove: r2Puzzle.playerToMove,
                source: 'LICHESS',
                opponentMove: r2Puzzle.opponentMoveUci ? {
                  from: r2Puzzle.opponentMoveUci.substring(0, 2),
                  to: r2Puzzle.opponentMoveUci.substring(2, 4),
                  san: r2Puzzle.opponentMoveSan,
                } : undefined,
              },
            });
          }
        } catch (r2Err) {
          console.warn('[Puzzles Route] Error fetching puzzle from R2 by ID:', r2Err);
        }
      }

      const allPool = VERIFIED_CATEGORY_PUZZLES.MIXED;
      const foundInPool = allPool.find((p) => p.id === requestedPuzzleId);
      if (foundInPool) {
        return NextResponse.json({
          success: true,
          puzzle: foundInPool,
        });
      }
      try {
        const bankRes = await getPuzzleBank({ search: requestedPuzzleId });
        if (bankRes.success && bankRes.data.puzzles.length > 0) {
          const p = bankRes.data.puzzles[0];
          let sideToMove: 'white' | 'black' = 'white';
          try {
            const c = new Chess(p.fen);
            sideToMove = c.turn() === 'w' ? 'white' : 'black';
          } catch {}
          return NextResponse.json({
            success: true,
            puzzle: {
              id: p.id,
              rating: p.rating,
              fen: p.fen,
              solution: p.solution,
              themes: [p.theme || 'tactics'],
              category: p.difficulty || category,
              sideToMove,
              source: 'ACADEMY',
              title: p.title,
              hint1: p.hint_1,
              explanation: p.explanation,
            },
          });
        }
      } catch {}
    }

    // 1. Live Daily Puzzle from Lichess official endpoint (with deterministic local day fallback)
    if (type === 'daily') {
      try {
        const lichessRes = await fetch('https://lichess.org/api/puzzle/daily', {
          next: { revalidate: 3600 }, // Cache for 1 hour
        });

        if (lichessRes.ok) {
          const data = await lichessRes.json();
          const { puzzle, game } = data;

          if (puzzle && game && game.pgn) {
            const chess = new Chess();
            chess.loadPgn(game.pgn);
            const history = chess.history({ verbose: true });

            const initialPly = puzzle.initialPly || history.length - 1;
            const setupChess = new Chess();
            for (let i = 0; i < initialPly; i++) {
              if (history[i]) setupChess.move(history[i]);
            }

            const startFen = setupChess.fen();
            const sideToMove = setupChess.turn() === 'w' ? 'white' : 'black';

            let opponentMove: any = undefined;
            if (initialPly > 0 && history[initialPly - 1]) {
              const last = history[initialPly - 1];
              opponentMove = {
                from: last.from,
                to: last.to,
                san: last.san,
              };
            }

            return NextResponse.json({
              success: true,
              puzzle: {
                id: puzzle.id,
                rating: puzzle.rating,
                fen: startFen,
                solution: puzzle.solution,
                themes: puzzle.themes,
                sideToMove,
                initialPly,
                category: 'DAILY_PUZZLE',
                opponentMove,
              },
            });
          }
        }
      } catch (liveErr) {
        console.warn('[Lichess API] Daily puzzle live fetch warning:', liveErr);
      }

      // Consistent deterministic local calendar day fallback
      const dateStr = searchParams.get('date') || new Date().toISOString().split('T')[0];
      const dayNum = parseInt(dateStr.replace(/\D/g, ''), 10) || new Date().getDate();
      const pool = VERIFIED_CATEGORY_PUZZLES.TACTICS;
      const fallback = pool[dayNum % pool.length] || pool[0];
      return NextResponse.json({
        success: true,
        puzzle: {
          ...fallback,
          category: 'DAILY_PUZZLE',
        },
      });
    }

    // 2. Academy Puzzle Bank Priority (Only if no specific tactical theme was requested)
    let academyCount = 0;
    if (!explicitTheme || explicitTheme === 'ALL') {
      try {
        const minR = targetRating ? Math.max(400, targetRating - 200) : undefined;
        const maxR = targetRating ? targetRating + 200 : undefined;
        const bankRes = await getPuzzleBank({
          theme: category === 'MIXED' ? undefined : category,
          minRating: minR,
          maxRating: maxR,
          limit: 30,
        });

        if (bankRes.success && bankRes.data.puzzles.length > 0) {
          const excludeSet = new Set(excludeIds);
          const eligible = bankRes.data.puzzles.filter((p) => !excludeSet.has(p.id));
          academyCount = eligible.length;

          // Priority Hybrid: If the student has not completed all Academy puzzles for this tier, serve them first
          if (index < eligible.length) {
            const p = eligible[index];
            let sideToMove: 'white' | 'black' = 'white';
            try {
              const c = new Chess(p.fen);
              sideToMove = c.turn() === 'w' ? 'white' : 'black';
            } catch {}

            return NextResponse.json({
              success: true,
              puzzle: {
                id: p.id,
                rating: p.rating,
                fen: p.fen,
                solution: p.solution,
                themes: [p.theme || 'tactics'],
                category: p.difficulty || category,
                sideToMove,
                source: 'ACADEMY',
                title: p.title,
                hint1: p.hint_1,
                explanation: p.explanation,
              },
              source: 'ACADEMY_BANK',
              totalInCategory: eligible.length,
              nextIndex: index + 1,
            });
          }
        }
      } catch (e) {
        console.warn('[Puzzles Route] Error querying Academy Puzzle Bank:', e);
      }
    }

    // 3. Cloudflare R2 Category & Rating Pool
    if (isR2Configured()) {
      try {
        const categoryThemeMap: Record<string, string> = {
          CHECKMATE: 'mateIn2',
          TACTICS: 'fork',
          ENDGAME: 'endgame',
          CALCULATION: 'long',
        };
        const targetTheme = explicitTheme || categoryThemeMap[category];
        let r2List: any[] = [];
        if (targetTheme && targetTheme !== 'ALL') {
          r2List = await getPuzzlesByTheme(targetTheme, {
            targetRating,
            count: 10,
            excludeIds,
          });
        } else {
          const bandKey = targetRating ? getRatingBandKey(targetRating) : 'band_1200_1399';
          r2List = await getPuzzlesByRatingBand(bandKey, {
            count: 10,
            excludeIds,
          });
        }
        if (r2List && r2List.length > 0) {
          const p = r2List[Math.floor(Math.random() * r2List.length)];
          return NextResponse.json({
            success: true,
            puzzle: {
              id: p.id,
              rating: p.rating,
              fen: p.initialFen,
              solution: p.solution,
              themes: p.themes,
              category: explicitTheme || category,
              sideToMove: p.playerToMove,
              source: 'LICHESS',
              opponentMove: p.opponentMoveUci ? {
                from: p.opponentMoveUci.substring(0, 2),
                to: p.opponentMoveUci.substring(2, 4),
                san: p.opponentMoveSan,
              } : undefined,
            },
            totalInCategory: 1000,
            nextIndex: index + 1,
          });
        }
      } catch (e) {
        console.warn('[Puzzles Route] Error querying R2 category bank:', e);
      }
    }

    // 4. Smooth Fallback to Verified Category Puzzles with adaptive rating proximity
    const pool = VERIFIED_CATEGORY_PUZZLES[category] || VERIFIED_CATEGORY_PUZZLES.MIXED;
    let sortedPool = pool;
    if (targetRating) {
      sortedPool = [...pool].sort(
        (a, b) => Math.abs(a.rating - targetRating) - Math.abs(b.rating - targetRating)
      );
    }
    const lichessIndex = Math.max(0, index - academyCount);
    const selectedPuzzle = sortedPool[lichessIndex % sortedPool.length] || pool[0];

    return NextResponse.json({
      success: true,
      puzzle: {
        ...selectedPuzzle,
        source: 'LICHESS',
      },
      totalInCategory: sortedPool.length,
      nextIndex: index + 1,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to fetch puzzle' },
      { status: 500 }
    );
  }
}
