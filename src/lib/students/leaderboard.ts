import { createSupabaseAdmin } from '../supabase/admin';
import { InternalServerError, type Result } from '../errors';
import { parseStudentStats } from './stats';

/**
 * Academy leaderboard — what students may see of each other.
 *
 * Privacy rule (decided 2026-11-29): a student sees ONLY other students' display name, avatar,
 * rank and the points that board ranks by. Never a classmate's accuracy, streak, level, mistakes,
 * themes, username, internal id, or a rating they have not earned. Nothing here is invented:
 * the old version mixed simulated "peers" and a made-up "You" row into the real standings.
 */

export type LeaderboardCategory = 'xp' | 'tactics' | 'homework' | 'rating';

export interface LeaderboardEntry {
  rank: number;
  name: string;
  avatar: string;
  /** The number this board ranks by (XP, puzzles solved, workbooks done, or puzzle rating). */
  points: number;
  isYou: boolean;
}

export interface StandingLine {
  /** null when this board does not rank the student (e.g. no puzzle rating earned yet) — show "—". */
  rank: number | null;
  points: number | null;
}

export interface LeaderboardResponse {
  entries: Record<LeaderboardCategory, LeaderboardEntry[]>;
  yourStanding: Record<LeaderboardCategory, StandingLine> | null;
  totalStudents: number;
  lastUpdated: string;
}

export const LEADERBOARD_TOP = 20;

const AVATAR_POOL = ['👑', '🦁', '⚡', '🐉', '🎯', '🦅', '🐺', '🔥', '🛡️', '⚔️', '♟️', '♞', '♝', '♜', '♛', '♚'];

/** A stable emoji per student, derived from the id — the id itself never leaves the server. */
function avatarFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash << 5) - hash + id.charCodeAt(i);
    hash |= 0;
  }
  return AVATAR_POOL[Math.abs(hash) % AVATAR_POOL.length];
}

/** "Aarav S." — first name and last initial. Never a username or an email. */
export function displayName(firstName?: string | null, lastName?: string | null): string {
  const f = (firstName || '').trim();
  if (!f) return 'Academy Student';
  const l = (lastName || '').trim();
  return l ? `${f} ${l[0].toUpperCase()}.` : f;
}

/** One student's numbers, as the database knows them. */
export interface RawStudent {
  /** Internal key (the user id). Used only to mark "you"; never sent out. */
  key: string;
  name: string;
  xp: number;
  puzzlesSolved: number;
  homeworkDone: number;
  /** Puzzle rating — null until the student has been rated on at least one puzzle. */
  rating: number | null;
}

const METRIC: Record<LeaderboardCategory, (s: RawStudent) => number | null> = {
  xp: (s) => s.xp,
  tactics: (s) => s.puzzlesSolved,
  homework: (s) => s.homeworkDone,
  rating: (s) => s.rating,
};

/** Pure: ranks the students on each board. Ties share a rank (1, 2, 2, 4). */
export function buildLeaderboard(students: RawStudent[], youKey?: string, now: Date = new Date()): LeaderboardResponse {
  const entries = {} as Record<LeaderboardCategory, LeaderboardEntry[]>;
  const standing = {} as Record<LeaderboardCategory, StandingLine>;

  (Object.keys(METRIC) as LeaderboardCategory[]).forEach((cat) => {
    const ranked = students
      .map((s) => ({ s, points: METRIC[cat](s) }))
      .filter((r): r is { s: RawStudent; points: number } => r.points !== null)
      .sort((a, b) => b.points - a.points || a.s.name.localeCompare(b.s.name));

    const withRank = ranked.map((r) => ({
      ...r,
      rank: 1 + ranked.filter((o) => o.points > r.points).length,
    }));

    const toEntry = (r: (typeof withRank)[number]): LeaderboardEntry => ({
      rank: r.rank,
      name: r.s.name,
      avatar: avatarFor(r.s.key),
      points: r.points,
      isYou: !!youKey && r.s.key === youKey,
    });

    const top = withRank.slice(0, LEADERBOARD_TOP).map(toEntry);
    const you = withRank.find((r) => !!youKey && r.s.key === youKey);
    // The student's own row is always shown, even outside the top list.
    if (you && !top.some((e) => e.isYou)) top.push(toEntry(you));

    entries[cat] = top;
    standing[cat] = you ? { rank: you.rank, points: you.points } : { rank: null, points: null };
  });

  return {
    entries,
    yourStanding: youKey && students.some((s) => s.key === youKey) ? standing : null,
    totalStudents: students.length,
    lastUpdated: now.toISOString(),
  };
}

// ─── Database ────────────────────────────────────────────────────────────────

/** Reads every page of a table (the API caps one response at 1000 rows). */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  maxPages = 30
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < maxPages; i++) {
    const { data, error } = await page(i * pageSize, i * pageSize + pageSize - 1);
    if (error) throw error;
    const rows = data || [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

export async function getAcademyLeaderboard(currentUserId?: string): Promise<Result<LeaderboardResponse>> {
  try {
    const admin = createSupabaseAdmin();

    const users = await fetchAll<any>((from, to) =>
      admin
        .from('users')
        .select('id, first_name, last_name, is_active')
        .eq('role', 'STUDENT')
        .is('archived_at', null)
        .order('id')
        .range(from, to)
    );
    const students = users.filter((u) => u.is_active !== false);

    const profiles = await fetchAll<any>((from, to) =>
      admin.from('student_profiles').select('id, user_id, notes').is('archived_at', null).order('id').range(from, to)
    );
    const profileByUser = new Map<string, { id: string; notes: string | null }>();
    profiles.forEach((p) => p.user_id && profileByUser.set(p.user_id, { id: p.id, notes: p.notes }));

    // Homework completed = submissions on the student's assignments.
    const assignments = await fetchAll<any>((from, to) =>
      admin.from('homework_assignments').select('id, student_id').order('id').range(from, to)
    );
    const assignmentOwner = new Map<string, string>();
    assignments.forEach((a) => a.student_id && assignmentOwner.set(a.id, a.student_id));
    const submissions = await fetchAll<any>((from, to) =>
      admin.from('homework_submissions').select('assignment_id').order('assignment_id').range(from, to)
    );
    const homeworkByProfile = new Map<string, number>();
    submissions.forEach((s) => {
      const owner = assignmentOwner.get(s.assignment_id);
      if (owner) homeworkByProfile.set(owner, (homeworkByProfile.get(owner) || 0) + 1);
    });

    const raw: RawStudent[] = students.map((u) => {
      const profile = profileByUser.get(u.id);
      const stats = parseStudentStats(profile?.notes ?? null);
      const attempted = stats.puzzlesAttempted || 0;
      return {
        key: u.id,
        name: displayName(u.first_name, u.last_name),
        xp: stats.xp || 0,
        puzzlesSolved: stats.puzzlesSolved || 0,
        homeworkDone: profile ? homeworkByProfile.get(profile.id) || 0 : 0,
        rating: attempted > 0 && typeof stats.tacticalRating === 'number' ? stats.tacticalRating : null,
      };
    });

    return { success: true, data: buildLeaderboard(raw, currentUserId) };
  } catch (err) {
    console.error('[getAcademyLeaderboard] Unexpected error:', err);
    return {
      success: false,
      error: new InternalServerError(err instanceof Error ? err.message : 'Failed to fetch academy leaderboard'),
    };
  }
}

/** An honest empty leaderboard (used when the data cannot be loaded). */
export function emptyLeaderboard(): LeaderboardResponse {
  return buildLeaderboard([]);
}
