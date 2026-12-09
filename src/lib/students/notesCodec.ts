/**
 * One place that understands `student_profiles.notes`.
 *
 * That single text column holds up to THREE different things, in this order:
 *
 *   1. the profile  — a JSON object `{ text, fideRating, country, ... }` (or a plain-text note)
 *   2. saved games  — `__SAVED_GAMES__=[...]__END_SAVED_GAMES__` (only when the saved_games table is missing)
 *   3. the stats    — `=== CHESSHUB_STATS ===` followed by the XP / rating / streak JSON
 *
 * Before this module, every writer handled only the part it knew about. A coach saving a note, a
 * student saving their settings, or an admin editing the profile read the whole column as ONE JSON
 * document, failed to parse it (the stats follow the JSON), and wrote the stats back as plain text —
 * so the student's XP, rating and streak silently reset to defaults.
 *
 * Rule for every writer: split, change only YOUR part, join. Never build `notes` from scratch.
 *
 * Pure functions, no server imports — the admin forms use the reader from the browser too.
 */

export const STATS_MARKER = '=== CHESSHUB_STATS ===';
const GAMES_BLOCK_RE = /__SAVED_GAMES__=[\s\S]*?__END_SAVED_GAMES__/;

export interface SplitNotes {
  /** The part people edit: the profile JSON text or a plain note ('' when there is none). */
  profile: string;
  /** The saved-games block, verbatim ('' when there is none). */
  games: string;
  /** The raw text after the stats marker, or null when the student has no stats yet. */
  statsJson: string | null;
}

/**
 * Split `notes` into its three parts. Tolerant of the order: a games block that an older writer put
 * AFTER the stats is lifted out, so the stats text stays valid JSON again.
 */
export function splitStudentNotes(notes: string | null | undefined): SplitNotes {
  if (!notes) return { profile: '', games: '', statsJson: null };

  const unwrapped = unwrapDamagedProfile(notes);
  if (unwrapped) return unwrapped;

  let rest = notes;
  let games = '';
  const gm = GAMES_BLOCK_RE.exec(rest);
  if (gm) {
    games = gm[0];
    rest = rest.slice(0, gm.index) + rest.slice(gm.index + games.length);
  }

  let statsJson: string | null = null;
  // The real stats block is always the last thing in the column.
  const at = rest.lastIndexOf(STATS_MARKER);
  if (at !== -1) {
    statsJson = rest.slice(at + STATS_MARKER.length).trim();
    rest = rest.slice(0, at);
  }

  return { profile: rest.trim(), games, statsJson };
}

/**
 * A row an OLD writer already damaged: it failed to parse "profile + stats" as JSON, treated the whole
 * column as plain text and wrapped it into the profile's `text` field — so the stats now sit, escaped,
 * inside that string. The stats inside are still intact, so pull them back out.
 *
 * The recovered stats lose their `rev`: the raw text no longer has an unescaped `"rev":N,` for the
 * conditional write to match on, so the row must count as "never revised" (rev 0) until the next save
 * writes it in the normal layout. Keeping the old rev would make every later save look like a conflict.
 */
function unwrapDamagedProfile(notes: string): SplitNotes | null {
  const trimmed = notes.trim();
  if (!trimmed.startsWith('{') || !trimmed.includes(STATS_MARKER)) return null;

  let obj: any;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (typeof obj.text !== 'string' || !obj.text.includes(STATS_MARKER)) return null;

  const inner = splitStudentNotes(obj.text);
  return {
    profile: JSON.stringify({ ...obj, text: inner.profile }),
    games: inner.games,
    statsJson: inner.statsJson == null ? null : withoutRev(inner.statsJson),
  };
}

function withoutRev(statsJson: string): string {
  try {
    const obj = JSON.parse(statsJson);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      const { rev: _rev, ...rest } = obj as Record<string, unknown>;
      return JSON.stringify(rest);
    }
  } catch {
    /* leave unreadable stats as they are */
  }
  return statsJson;
}

/** Join the parts back, in the one canonical order. Empty parts are left out. */
export function joinStudentNotes(parts: { profile?: string; games?: string; statsJson?: string | null }): string {
  const out: string[] = [];
  const profile = (parts.profile ?? '').trim();
  if (profile) out.push(profile);
  if (parts.games) out.push(parts.games);
  if (parts.statsJson != null) out.push(`${STATS_MARKER}\n${parts.statsJson}`);
  return out.join('\n\n');
}

/** Everything the profile JSON can hold. Unknown keys are kept, never dropped. */
export interface ProfileNotes {
  text: string;
  fideRating?: number | null;
  country?: string | null;
  emergencyContact?: string | null;
  phone?: string | null;
  lichessUsername?: string | null;
  lichess?: unknown;
  [key: string]: unknown;
}

/** A free-text note must never carry the machine blocks (a stale form can send them back). */
function cleanText(text: string): string {
  let t = text;
  if (t.includes('__SAVED_GAMES__=')) t = t.replace(GAMES_BLOCK_RE, '');
  const at = t.indexOf(STATS_MARKER);
  if (at !== -1) t = t.slice(0, at);
  return t === text ? text : t.trim();
}

/**
 * Read the profile part of `notes`. Never throws. A plain-text note comes back as `{ text }`.
 * Stats and saved games are NOT part of the profile and are never returned here.
 */
export function parseProfileNotes(notes: string | null | undefined): ProfileNotes {
  const { profile } = splitStudentNotes(notes);
  if (profile.startsWith('{')) {
    try {
      const parsed = JSON.parse(profile);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ...parsed, text: typeof parsed.text === 'string' ? cleanText(parsed.text) : '' };
      }
    } catch {
      /* not JSON: it is a plain-text note */
    }
  }
  return { text: cleanText(profile) };
}

export function serializeProfileNotes(profile: ProfileNotes): string {
  return JSON.stringify({ ...profile, text: cleanText(typeof profile.text === 'string' ? profile.text : '') });
}

/**
 * Move the stats revision on by one WITHOUT re-reading the stats (unknown fields stay as they are).
 * Any writer that changes `notes` must do this, so a stats writer that read the old text notices
 * (see statsStore: its conditional write checks `"rev":N,`).
 */
export function bumpStatsRev(statsJson: string): string {
  try {
    const obj = JSON.parse(statsJson);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      const { rev, ...rest } = obj as Record<string, unknown>;
      return JSON.stringify({ rev: (typeof rev === 'number' ? rev : 0) + 1, ...rest });
    }
  } catch {
    /* unreadable stats are left exactly as they are */
  }
  return statsJson;
}

/**
 * The new `notes` text when only the PROFILE part changes: saved games and stats are carried over
 * untouched (stats get a new revision).
 */
export function replaceProfilePart(existingNotes: string | null | undefined, profile: ProfileNotes): string {
  const { games, statsJson } = splitStudentNotes(existingNotes);
  return joinStudentNotes({
    profile: serializeProfileNotes(profile),
    games,
    statsJson: statsJson == null ? null : bumpStatsRev(statsJson),
  });
}
