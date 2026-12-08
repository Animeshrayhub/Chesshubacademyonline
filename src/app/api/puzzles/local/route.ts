import { NextResponse } from 'next/server';
import { readFileSync, existsSync } from 'fs';
import path from 'path';
import { getCurrentUser } from '@/lib/supabase/auth';
import {
  isR2Configured,
  getPuzzleById,
  getPuzzlesByRatingBand,
  getPuzzlesByTheme,
  mapDifficultyToBandKey,
} from '@/lib/r2/puzzles';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * GET /api/puzzles/local
 *
 * Requires an authenticated user. Solutions are withheld — active puzzle solving
 * must go through POST /api/puzzles/attempt.
 */

const PUZZLES_DIR = path.join(process.cwd(), 'public', 'puzzles');

function loadLocalJson(filePath: string): any[] {
  if (!existsSync(filePath)) return [];
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return [];
  }
}

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401, headers: NO_STORE });
    }

    const { searchParams } = new URL(request.url);
    const puzzleIdParam = searchParams.get('puzzleId') || searchParams.get('id');
    const ratingParam = searchParams.get('rating')?.toLowerCase() || '';
    const themeParam = searchParams.get('theme') || '';
    const diffParam = searchParams.get('difficulty')?.toLowerCase() || '';
    const count = Math.min(50, Math.max(1, parseInt(searchParams.get('count') || '5', 10)));
    const excludeRaw = searchParams.get('exclude') || '';
    const excludeIds = excludeRaw ? excludeRaw.split(',') : [];

    // 1. Primary: Cloudflare R2 Private Bucket Integration
    if (isR2Configured()) {
      let r2Puzzles: any[] = [];

      if (puzzleIdParam) {
        const single = await getPuzzleById(puzzleIdParam);
        if (single) {
          r2Puzzles = [single];
        }
      } else if (themeParam) {
        const targetBand = ratingParam || diffParam ? mapDifficultyToBandKey(ratingParam || diffParam) : undefined;
        r2Puzzles = await getPuzzlesByTheme(themeParam, {
          ratingBand: targetBand,
          count,
          excludeIds,
        });
      } else {
        const bandKey = mapDifficultyToBandKey(ratingParam || diffParam || 'intermediate');
        r2Puzzles = await getPuzzlesByRatingBand(bandKey, {
          count,
          excludeIds,
        });
      }

      if (r2Puzzles && r2Puzzles.length > 0) {
        const sanitized = r2Puzzles.map((p) => ({
          ...p,
          solution: [],
          solutionWithheld: true,
          fen: p.preMoveFen || p.initialFen,
        }));

        return NextResponse.json(
          { puzzles: sanitized, total: sanitized.length, source: 'r2' },
          { headers: NO_STORE }
        );
      }
    }

    // 2. Resilient Local Filesystem Fallback
    const indexPath = path.join(PUZZLES_DIR, 'index.json');
    if (!existsSync(indexPath)) {
      return NextResponse.json(
        {
          error: 'Puzzle database currently unavailable.',
          puzzles: [],
          total: 0,
          source: 'none',
        },
        { status: 503 }
      );
    }

    let puzzles: any[] = [];
    if (themeParam) {
      const safeTheme = themeParam.replace(/[^a-zA-Z0-9_-]/g, '');
      const themePath = path.join(PUZZLES_DIR, 'by-theme', `${safeTheme}.json`);
      puzzles = loadLocalJson(themePath);
    } else {
      puzzles = loadLocalJson(path.join(PUZZLES_DIR, 'all.json'));
    }

    const excludeSet = new Set(excludeIds);
    if (excludeSet.size > 0) {
      puzzles = puzzles.filter((p: any) => !excludeSet.has(p.id));
    }

    for (let i = puzzles.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [puzzles[i], puzzles[j]] = [puzzles[j], puzzles[i]];
    }

    const results = puzzles.slice(0, count).map((p: any) => {
      const { moves: _moves, ...rest } = p;
      return {
        ...rest,
        solution: [],
        solutionWithheld: true,
      };
    });

    return NextResponse.json(
      { puzzles: results, total: puzzles.length, source: 'local' },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    console.error('[/api/puzzles/local] Error:', err);
    return NextResponse.json(
      { error: 'Internal server error', details: err?.message },
      { status: 500 }
    );
  }
}
