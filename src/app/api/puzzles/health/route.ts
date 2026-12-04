import { NextResponse } from 'next/server';
import { checkRole } from '@/lib/permissions';
import { puzzleSourceHealth } from '@/lib/puzzles/resolver';

export const dynamic = 'force-dynamic';

/**
 * GET /api/puzzles/health — tells an admin or coach whether students can actually be served
 * puzzles: how many Academy puzzles exist, whether Cloudflare R2 is configured, and plain-language
 * warnings (e.g. "only 40 puzzles in total — students will run out quickly").
 * It reports counts only — no puzzle content, no student data.
 */
export async function GET() {
  const auth = await checkRole(['ADMIN', 'COACH']);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.message }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const health = await puzzleSourceHealth();
  return NextResponse.json({ success: true, health }, { headers: { 'Cache-Control': 'private, no-store' } });
}
