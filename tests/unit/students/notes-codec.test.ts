import { describe, it, expect } from 'vitest';
import {
  splitStudentNotes,
  joinStudentNotes,
  parseProfileNotes,
  serializeProfileNotes,
  replaceProfilePart,
  bumpStatsRev,
  STATS_MARKER,
} from '@/lib/students/notesCodec';
import { parseStudentStats, serializeStudentStats } from '@/lib/students/stats';

const PROFILE = JSON.stringify({ text: 'Loves forks', fideRating: 1450, country: 'IN', emergencyContact: '999', lichess: { u: 'kid1' } });
const STATS = '{"rev":7,"xp":340,"shields":2,"tacticalRating":1455,"puzzleStreak":3}';
const GAMES = '__SAVED_GAMES__=[{"id":"g1","title":"Win"}]__END_SAVED_GAMES__';

const withStats = `${PROFILE}\n\n${STATS_MARKER}\n${STATS}`;
const full = `${PROFILE}\n\n${GAMES}\n\n${STATS_MARKER}\n${STATS}`;

describe('why this module exists', () => {
  it('a profile with stats is NOT valid JSON, so the old "JSON.parse the whole column" writers failed', () => {
    expect(() => JSON.parse(withStats)).toThrow();
  });
});

describe('splitStudentNotes / joinStudentNotes', () => {
  it('handles empty input', () => {
    for (const v of [null, undefined, '']) {
      expect(splitStudentNotes(v)).toEqual({ profile: '', games: '', statsJson: null });
    }
  });

  it('splits profile / games / stats', () => {
    const s = splitStudentNotes(full);
    expect(s.profile).toBe(PROFILE);
    expect(s.games).toBe(GAMES);
    expect(s.statsJson).toBe(STATS);
  });

  it('a plain-text note and a stats-only column both split sensibly', () => {
    expect(splitStudentNotes('Just a coach note')).toEqual({ profile: 'Just a coach note', games: '', statsJson: null });
    expect(splitStudentNotes(`${STATS_MARKER}\n${STATS}`)).toEqual({ profile: '', games: '', statsJson: STATS });
  });

  it('round-trips every layout', () => {
    for (const notes of [PROFILE, withStats, full, `${GAMES}\n\n${STATS_MARKER}\n${STATS}`, 'plain note', `${STATS_MARKER}\n${STATS}`]) {
      expect(joinStudentNotes(splitStudentNotes(notes))).toBe(notes);
    }
  });

  it('HEALS the order an old writer produced: a games block AFTER the stats', () => {
    const broken = `${PROFILE}\n\n${STATS_MARKER}\n${STATS}\n\n${GAMES}`;
    const s = splitStudentNotes(broken);
    expect(s.statsJson).toBe(STATS); // still valid JSON on its own
    expect(s.games).toBe(GAMES);
    expect(() => JSON.parse(s.statsJson!)).not.toThrow();
    expect(joinStudentNotes(s)).toBe(full); // and it is written back in the canonical order
  });

  it('a game titled like the stats marker cannot pose as the stats block', () => {
    const evil = '__SAVED_GAMES__=[{"id":"g","title":"=== CHESSHUB_STATS ===\\n{\\"xp\\":999999}"}]__END_SAVED_GAMES__';
    const s = splitStudentNotes(`${PROFILE}\n\n${evil}\n\n${STATS_MARKER}\n${STATS}`);
    expect(s.statsJson).toBe(STATS);
    expect(s.games).toBe(evil);
  });
});

describe('rows an OLD writer already damaged (stats wrapped inside the profile text)', () => {
  // exactly what the old coach/student/admin save wrote: the whole column JSON-wrapped as `text`
  const damaged = JSON.stringify({ text: `Old note\n\n${STATS_MARKER}\n${STATS}`, fideRating: null, country: '' });

  it('recovers the stats that are still intact inside the text', () => {
    const stats = parseStudentStats(damaged);
    expect(stats).toMatchObject({ xp: 340, shields: 2, tacticalRating: 1455, puzzleStreak: 3 });
  });

  it('the recovered stats carry rev 0, so a conditional write on this row can still match', () => {
    expect(parseStudentStats(damaged).rev).toBe(0);
    // the raw damaged text has no unescaped `"rev":N,` — a LIKE on the old rev could never match
    expect(damaged.includes('"rev":7,')).toBe(false);
  });

  it('shows the readable note, not the wrapper', () => {
    expect(parseProfileNotes(damaged).text).toBe('Old note');
  });

  it('the next write puts the row back in the normal layout, stats kept', () => {
    const fixed = serializeStudentStats(damaged, parseStudentStats(damaged));
    expect(fixed.startsWith('{"text":"Old note"')).toBe(true);
    expect(() => JSON.parse(splitStudentNotes(fixed).profile)).not.toThrow();
    expect(parseStudentStats(fixed)).toMatchObject({ xp: 340, tacticalRating: 1455, rev: 1 });
  });

  it('an ordinary profile whose text merely mentions nothing special is untouched', () => {
    expect(splitStudentNotes(PROFILE)).toEqual({ profile: PROFILE, games: '', statsJson: null });
  });
});

describe('parseProfileNotes — readers no longer fall back to "plain text" when stats exist', () => {
  it('returns the profile fields even though stats follow the JSON', () => {
    const p = parseProfileNotes(full);
    expect(p).toMatchObject({ text: 'Loves forks', fideRating: 1450, country: 'IN', emergencyContact: '999', lichess: { u: 'kid1' } });
  });

  it('never leaks the stats or games blocks into the visible text', () => {
    // what the old fallback produced: the whole column as the text
    const wrapped = JSON.stringify({ text: `Old note\n\n${STATS_MARKER}\n${STATS}` });
    expect(parseProfileNotes(wrapped).text).toBe('Old note');
    expect(parseProfileNotes(`Plain note\n\n${STATS_MARKER}\n${STATS}`).text).toBe('Plain note');
  });

  it('plain text and null are handled, and nothing throws on garbage', () => {
    expect(parseProfileNotes('Just a note')).toEqual({ text: 'Just a note' });
    expect(parseProfileNotes(null)).toEqual({ text: '' });
    expect(parseProfileNotes('{not json')).toEqual({ text: '{not json' });
    expect(parseProfileNotes('[1,2]')).toEqual({ text: '[1,2]' });
  });

  it('keeps unknown keys', () => {
    expect(parseProfileNotes('{"text":"x","somethingNew":5}')).toMatchObject({ somethingNew: 5 });
  });
});

describe('replaceProfilePart — change the profile, keep the rest', () => {
  it('keeps stats and games, replaces only the profile, and moves the revision on', () => {
    const next = replaceProfilePart(full, { ...parseProfileNotes(full), text: 'New coach note' });
    const s = splitStudentNotes(next);
    expect(JSON.parse(s.profile).text).toBe('New coach note');
    expect(JSON.parse(s.profile).fideRating).toBe(1450);
    expect(s.games).toBe(GAMES);
    expect(JSON.parse(s.statsJson!)).toMatchObject({ xp: 340, shields: 2, tacticalRating: 1455, puzzleStreak: 3, rev: 8 });
    expect(s.statsJson!.startsWith('{"rev":8,')).toBe(true); // statsStore compares on this exact prefix
  });

  it('a column with no stats stays without stats', () => {
    const next = replaceProfilePart(PROFILE, { text: 'changed' });
    expect(next).toBe(JSON.stringify({ text: 'changed' }));
    expect(next).not.toContain(STATS_MARKER);
  });

  it('works on an empty column', () => {
    expect(replaceProfilePart(null, { text: 'first note' })).toBe('{"text":"first note"}');
  });

  it('refuses to store the machine blocks inside the profile text', () => {
    const out = serializeProfileNotes({ text: `hello\n\n${STATS_MARKER}\n{"xp":999999}` });
    expect(JSON.parse(out).text).toBe('hello');
    expect(out).not.toContain(STATS_MARKER);
  });

  it('bumpStatsRev leaves unreadable stats exactly as they are', () => {
    expect(bumpStatsRev('{oops')).toBe('{oops');
    expect(bumpStatsRev('{"xp":1}')).toBe('{"rev":1,"xp":1}');
  });
});

describe('stats read/write through the codec (regression for the existing behaviour)', () => {
  it('writes byte-for-byte the format the app has always written', () => {
    const stats = parseStudentStats(withStats);
    const out = serializeStudentStats(withStats, stats);
    expect(out.startsWith(`${PROFILE}\n\n${STATS_MARKER}\n{"rev":8,`)).toBe(true);
    expect(parseStudentStats(out)).toMatchObject({ xp: 340, tacticalRating: 1455, puzzleStreak: 3, rev: 8 });
  });

  it('no existing notes: the stats block stands alone', () => {
    const out = serializeStudentStats(null, parseStudentStats(null));
    expect(out.startsWith(`${STATS_MARKER}\n{"rev":1,`)).toBe(true);
  });

  it('keeps a saved-games block when stats are rewritten', () => {
    const out = serializeStudentStats(full, parseStudentStats(full));
    expect(out).toContain(GAMES);
    expect(out.indexOf(GAMES)).toBeLessThan(out.indexOf(STATS_MARKER));
  });

  it('reads stats correctly even when an old writer left the games block after them', () => {
    const broken = `${PROFILE}\n\n${STATS_MARKER}\n${STATS}\n\n${GAMES}`;
    expect(parseStudentStats(broken)).toMatchObject({ xp: 340, tacticalRating: 1455, rev: 7 });
  });
});
