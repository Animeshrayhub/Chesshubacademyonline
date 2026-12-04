import { describe, it, expect } from 'vitest';
import { buildLeaderboard, displayName, emptyLeaderboard, LEADERBOARD_TOP, type RawStudent } from '@/lib/students/leaderboard';

const s = (key: string, name: string, over: Partial<RawStudent> = {}): RawStudent => ({
  key,
  name,
  xp: 0,
  puzzlesSolved: 0,
  homeworkDone: 0,
  rating: null,
  ...over,
});

describe('leaderboard privacy: name, rank and points only', () => {
  const students = [
    s('user-aaa', 'Aarav S.', { xp: 500, puzzlesSolved: 40, homeworkDone: 3, rating: 1500 }),
    s('user-bbb', 'Mira K.', { xp: 300, puzzlesSolved: 55, homeworkDone: 5, rating: 1350 }),
    s('user-ccc', 'Ravi P.', { xp: 100, puzzlesSolved: 2, homeworkDone: 0, rating: null }),
  ];

  it('every entry carries only rank, name, avatar, points and isYou', () => {
    const lb = buildLeaderboard(students, 'user-bbb');
    for (const cat of ['xp', 'tactics', 'homework', 'rating'] as const) {
      for (const e of lb.entries[cat]) {
        expect(Object.keys(e).sort()).toEqual(['avatar', 'isYou', 'name', 'points', 'rank']);
      }
    }
  });

  it('never leaks internal ids, usernames, streaks, levels, divisions or a made-up ticker', () => {
    const text = JSON.stringify(buildLeaderboard(students, 'user-bbb'));
    expect(text).not.toMatch(/user-aaa|user-bbb|user-ccc/);
    expect(text).not.toMatch(/username|userId|streak|level|division|ticker|season|botLevel/i);
  });

  it('contains exactly the real students — no simulated peers, no invented "You" row', () => {
    const lb = buildLeaderboard(students, 'user-bbb');
    expect(lb.totalStudents).toBe(3);
    expect(lb.entries.xp).toHaveLength(3);
    expect(lb.entries.xp.filter((e) => e.isYou)).toHaveLength(1);
    expect(lb.entries.xp.find((e) => e.isYou)!.name).toBe('Mira K.');

    // a signed-in person who is NOT a student (coach/admin) gets no invented standing
    const coachView = buildLeaderboard(students, 'user-coach');
    expect(coachView.yourStanding).toBeNull();
    expect(coachView.entries.xp.some((e) => e.isYou)).toBe(false);
    expect(coachView.entries.xp).toHaveLength(3);
  });

  it('a rating that has not been earned is left out of the rating board and shown as null (—), never 1200', () => {
    const lb = buildLeaderboard(students, 'user-ccc');
    expect(lb.entries.rating.map((e) => e.name)).toEqual(['Aarav S.', 'Mira K.']);
    expect(lb.yourStanding!.rating).toEqual({ rank: null, points: null });
    expect(lb.yourStanding!.xp).toEqual({ rank: 3, points: 100 });
  });

  it('ranks each board by its own number', () => {
    const lb = buildLeaderboard(students, 'user-aaa');
    expect(lb.entries.xp.map((e) => e.name)).toEqual(['Aarav S.', 'Mira K.', 'Ravi P.']);
    expect(lb.entries.tactics.map((e) => e.name)).toEqual(['Mira K.', 'Aarav S.', 'Ravi P.']);
    expect(lb.entries.homework.map((e) => e.points)).toEqual([5, 3, 0]);
  });

  it('ties share a rank (1, 2, 2, 4)', () => {
    const lb = buildLeaderboard([s('a', 'A', { xp: 9 }), s('b', 'B', { xp: 5 }), s('c', 'C', { xp: 5 }), s('d', 'D', { xp: 1 })]);
    expect(lb.entries.xp.map((e) => e.rank)).toEqual([1, 2, 2, 4]);
  });

  it('shows the top list, and always adds the student\'s own row (with their true rank) when outside it', () => {
    const many = Array.from({ length: 50 }, (_, i) => s(`u${i}`, `Student ${String(i).padStart(2, '0')}`, { xp: 1000 - i }));
    const lb = buildLeaderboard(many, 'u40');
    expect(lb.entries.xp).toHaveLength(LEADERBOARD_TOP + 1);
    const you = lb.entries.xp[LEADERBOARD_TOP];
    expect(you).toMatchObject({ isYou: true, rank: 41, points: 960 });
    expect(lb.yourStanding!.xp).toEqual({ rank: 41, points: 960 });
  });

  it('an empty academy gives an empty board', () => {
    const lb = emptyLeaderboard();
    expect(lb.entries.xp).toEqual([]);
    expect(lb.totalStudents).toBe(0);
    expect(lb.yourStanding).toBeNull();
  });
});

describe('display names', () => {
  it('is the first name and last initial — never a username or email', () => {
    expect(displayName('Aarav', 'Sharma')).toBe('Aarav S.');
    expect(displayName('Aarav', '')).toBe('Aarav');
    expect(displayName(null, 'Sharma')).toBe('Academy Student');
    expect(displayName('', '')).toBe('Academy Student');
  });
});
