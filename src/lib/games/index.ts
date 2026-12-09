import { Chess } from 'chess.js';
import { createSupabaseAdmin } from '../supabase/admin';
import { splitStudentNotes, joinStudentNotes, bumpStatsRev } from '../students/notesCodec';
import {
  BaseError,
  DatabaseError,
  InternalServerError,
  ValidationError,
  type Result,
} from '../errors';

export interface SavedGame {
  id: string;
  student_id: string;
  title: string;
  pgn: string | null;
  lichess_url: string | null;
  created_at: string;
  white_player?: string | null;
  black_player?: string | null;
  result?: string | null; // '1-0' | '0-1' | '1/2-1/2' | '*' | 'in_progress'
  status?: 'completed' | 'in_progress';
  date?: string | null;
  event?: string | null;
  opening?: string | null;
  time_control?: string | null;
  fen?: string | null;
}

export interface PgnValidationResult {
  valid: boolean;
  error?: string;
  metadata?: {
    event?: string;
    site?: string;
    date?: string;
    round?: string;
    white?: string;
    black?: string;
    result?: string;
    timeControl?: string;
    eco?: string;
    opening?: string;
  };
  movesCount?: number;
  moves?: string[];
  finalFen?: string;
}

/**
 * Validates a PGN string structure using chess.js, extracting metadata, moves, and final FEN.
 */
export function validatePgn(pgnString: string): PgnValidationResult {
  if (!pgnString || !pgnString.trim()) {
    return { valid: false, error: 'PGN content is empty.' };
  }

  const cleanPgn = pgnString
    .replace(/\{[^}]*\}/g, '') // remove commentary
    .replace(/\$\d+/g, '')     // remove NAGs
    .trim();

  try {
    const chess = new Chess();
    chess.loadPgn(cleanPgn);

    const headers = chess.header() || {};
    const moves = chess.history();
    const finalFen = chess.fen();

    return {
      valid: true,
      metadata: {
        event: (headers.Event && headers.Event !== '?') ? headers.Event : undefined,
        site: (headers.Site && headers.Site !== '?') ? headers.Site : undefined,
        date: (headers.Date && headers.Date !== '????.??.??') ? headers.Date : undefined,
        round: (headers.Round && headers.Round !== '?') ? headers.Round : undefined,
        white: (headers.White && headers.White !== '?') ? headers.White : undefined,
        black: (headers.Black && headers.Black !== '?') ? headers.Black : undefined,
        result: headers.Result || '*',
        timeControl: headers.TimeControl || undefined,
        eco: headers.ECO || undefined,
        opening: headers.Opening || undefined,
      },
      movesCount: moves.length,
      moves,
      finalFen,
    };
  } catch (err: any) {
    return {
      valid: false,
      error: err?.message || 'Invalid PGN format or illegal move sequence.',
    };
  }
}

/**
 * Exports a SavedGame into a standard formatted PGN string.
 */
export function exportGameToPgn(game: SavedGame): string {
  if (game.pgn && game.pgn.trim().startsWith('[')) {
    return game.pgn.trim();
  }

  const dateStr = game.date || (game.created_at ? game.created_at.slice(0, 10).replace(/-/g, '.') : '????.??.??');
  const headers = [
    `[Event "${game.event || game.title || 'ChessHub Academy Game'}"]`,
    `[Site "ChessHub Academy (online)"]`,
    `[Date "${dateStr}"]`,
    `[Round "1"]`,
    `[White "${game.white_player || 'Student'}"]`,
    `[Black "${game.black_player || 'Opponent'}"]`,
    `[Result "${game.result || '*'}"]`,
  ];

  if (game.time_control) headers.push(`[TimeControl "${game.time_control}"]`);
  if (game.opening) headers.push(`[Opening "${game.opening}"]`);
  if (game.lichess_url) headers.push(`[LichessURL "${game.lichess_url}"]`);

  const moveText = game.pgn ? game.pgn.replace(/\[.*?\]\s*/g, '').trim() : '';
  const resultTag = game.result || '*';

  return `${headers.join('\n')}\n\n${moveText ? `${moveText} ${resultTag}` : resultTag}`.trim();
}

function parseGamesFromNotes(notesText: string | null | undefined): SavedGame[] {
  if (!notesText) return [];
  try {
    if (notesText.includes('__SAVED_GAMES__=')) {
      const jsonStr = notesText.split('__SAVED_GAMES__=')[1]?.split('__END_SAVED_GAMES__')[0];
      if (jsonStr) return JSON.parse(jsonStr);
    }
  } catch (e) {
    console.error('Error parsing saved games from notes:', e);
  }
  return [];
}

function serializeGamesToNotes(notesText: string | null | undefined, games: SavedGame[]): string {
  // The games block goes BEFORE the stats block. Appending it at the very end (as this used to)
  // left text after the stats JSON, so the stats could no longer be parsed and reset to defaults.
  const { profile, statsJson } = splitStudentNotes(notesText);
  const block = `__SAVED_GAMES__=${JSON.stringify(games)}__END_SAVED_GAMES__`;
  return joinStudentNotes({ profile, games: block, statsJson: statsJson == null ? null : bumpStatsRev(statsJson) });
}

/**
 * Saves a chess game for a student with automatic metadata extraction.
 */
export async function saveSavedGame(
  studentProfileId: string,
  title: string,
  pgn: string | null,
  lichessUrl: string | null,
  extraMetadata?: Partial<SavedGame>
): Promise<Result<SavedGame>> {
  try {
    const admin = createSupabaseAdmin();

    // Auto-extract metadata from PGN if present
    let extracted: Partial<SavedGame> = {};
    if (pgn) {
      const val = validatePgn(pgn);
      if (val.valid && val.metadata) {
        extracted = {
          white_player: val.metadata.white || null,
          black_player: val.metadata.black || null,
          result: val.metadata.result || '*',
          date: val.metadata.date || null,
          event: val.metadata.event || null,
          opening: val.metadata.opening || null,
          time_control: val.metadata.timeControl || null,
          fen: val.finalFen || null,
        };
      }
    }

    const newGame: SavedGame = {
      id: crypto.randomUUID(),
      student_id: studentProfileId,
      title: title || 'Saved Game',
      pgn: pgn || null,
      lichess_url: lichessUrl || null,
      created_at: new Date().toISOString(),
      white_player: extraMetadata?.white_player ?? extracted.white_player ?? null,
      black_player: extraMetadata?.black_player ?? extracted.black_player ?? null,
      result: extraMetadata?.result ?? extracted.result ?? '*',
      status: extraMetadata?.status ?? 'completed',
      date: extraMetadata?.date ?? extracted.date ?? null,
      event: extraMetadata?.event ?? extracted.event ?? null,
      opening: extraMetadata?.opening ?? extracted.opening ?? null,
      time_control: extraMetadata?.time_control ?? extracted.time_control ?? null,
      fen: extraMetadata?.fen ?? extracted.fen ?? null,
    };

    // Try primary table first
    const { data, error } = await admin
      .from('saved_games')
      .insert({
        id: newGame.id,
        student_id: studentProfileId,
        title: newGame.title,
        pgn: newGame.pgn,
        lichess_url: newGame.lichess_url,
        white_player: newGame.white_player,
        black_player: newGame.black_player,
        result: newGame.result,
        status: newGame.status,
        event: newGame.event,
        opening: newGame.opening,
        time_control: newGame.time_control,
        fen: newGame.fen,
      })
      .select('*')
      .single();

    if (!error && data) {
      return { success: true, data: data as SavedGame };
    }

    // If enhanced columns didn't exist yet, retry with base columns
    if (error && error.message.includes('column')) {
      const { data: baseData, error: baseErr } = await admin
        .from('saved_games')
        .insert({
          id: newGame.id,
          student_id: studentProfileId,
          title: newGame.title,
          pgn: newGame.pgn,
          lichess_url: newGame.lichess_url,
        })
        .select('*')
        .single();

      if (!baseErr && baseData) {
        return { success: true, data: { ...newGame, ...baseData } };
      }
    }

    // Fallback: Store in student_profiles.notes if table does not exist
    const { data: profile } = await admin
      .from('student_profiles')
      .select('notes')
      .eq('id', studentProfileId)
      .maybeSingle();

    const existingGames = parseGamesFromNotes(profile?.notes);
    const updatedGames = [newGame, ...existingGames];
    const newNotes = serializeGamesToNotes(profile?.notes, updatedGames);

    await admin
      .from('student_profiles')
      .update({ notes: newNotes, updated_at: new Date().toISOString() })
      .eq('id', studentProfileId);

    return { success: true, data: newGame };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

/**
 * Returns list of saved games for a student with optional search & filtering.
 */
export async function getStudentSavedGames(
  studentProfileId: string,
  filter?: {
    search?: string;
    result?: string;
    opponent?: string;
    opening?: string;
    status?: string;
  }
): Promise<Result<SavedGame[]>> {
  try {
    const admin = createSupabaseAdmin();

    let query = admin
      .from('saved_games')
      .select('*')
      .eq('student_id', studentProfileId)
      .order('created_at', { ascending: false });

    if (filter?.result && filter.result !== 'ALL') {
      query = query.eq('result', filter.result);
    }
    if (filter?.status && filter.status !== 'ALL') {
      query = query.eq('status', filter.status);
    }

    const { data, error } = await query;

    let games: SavedGame[] = [];
    if (!error && data) {
      games = data as SavedGame[];
    } else {
      // Fallback: Read from student_profiles.notes
      const { data: profile } = await admin
        .from('student_profiles')
        .select('notes')
        .eq('id', studentProfileId)
        .maybeSingle();

      games = parseGamesFromNotes(profile?.notes);
    }

    // Apply client-side/in-memory filtering for search text, opponent, and opening
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      games = games.filter(
        (g) =>
          g.title.toLowerCase().includes(q) ||
          g.white_player?.toLowerCase().includes(q) ||
          g.black_player?.toLowerCase().includes(q) ||
          g.opening?.toLowerCase().includes(q) ||
          g.event?.toLowerCase().includes(q)
      );
    }

    if (filter?.opponent) {
      const opp = filter.opponent.toLowerCase();
      games = games.filter(
        (g) =>
          g.white_player?.toLowerCase().includes(opp) ||
          g.black_player?.toLowerCase().includes(opp)
      );
    }

    if (filter?.opening) {
      const op = filter.opening.toLowerCase();
      games = games.filter((g) => g.opening?.toLowerCase().includes(op));
    }

    return { success: true, data: games };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

/**
 * Updates a saved game (e.g. rename title, update result/status).
 */
export async function updateSavedGame(
  gameId: string,
  studentProfileId: string,
  updates: Partial<SavedGame>
): Promise<Result<SavedGame>> {
  try {
    const admin = createSupabaseAdmin();

    const allowedUpdates: Record<string, any> = {};
    if (updates.title !== undefined) allowedUpdates.title = updates.title;
    if (updates.status !== undefined) allowedUpdates.status = updates.status;
    if (updates.result !== undefined) allowedUpdates.result = updates.result;
    if (updates.opening !== undefined) allowedUpdates.opening = updates.opening;
    if (updates.pgn !== undefined) allowedUpdates.pgn = updates.pgn;
    if (updates.lichess_url !== undefined) allowedUpdates.lichess_url = updates.lichess_url;

    const { data, error } = await admin
      .from('saved_games')
      .update(allowedUpdates)
      .eq('id', gameId)
      .eq('student_id', studentProfileId)
      .select('*')
      .single();

    if (!error && data) {
      return { success: true, data: data as SavedGame };
    }

    // Fallback: update in student_profiles.notes
    const { data: profile } = await admin
      .from('student_profiles')
      .select('notes')
      .eq('id', studentProfileId)
      .maybeSingle();

    const existingGames = parseGamesFromNotes(profile?.notes);
    const index = existingGames.findIndex((g) => g.id === gameId);
    if (index === -1) {
      return { success: false, error: new DatabaseError('Saved game not found.', null) };
    }

    existingGames[index] = { ...existingGames[index], ...allowedUpdates };
    const newNotes = serializeGamesToNotes(profile?.notes, existingGames);

    await admin
      .from('student_profiles')
      .update({ notes: newNotes, updated_at: new Date().toISOString() })
      .eq('id', studentProfileId);

    return { success: true, data: existingGames[index] };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

/**
 * Fetches single saved game details.
 */
export async function getSavedGameDetails(
  gameId: string
): Promise<Result<SavedGame>> {
  try {
    const admin = createSupabaseAdmin();

    const { data, error } = await admin
      .from('saved_games')
      .select('*')
      .eq('id', gameId)
      .single();

    if (!error && data) {
      return { success: true, data: data as SavedGame };
    }

    // Search across profiles if table missing
    const { data: profiles } = await admin
      .from('student_profiles')
      .select('notes');

    if (profiles) {
      for (const p of profiles) {
        const games = parseGamesFromNotes(p.notes);
        const match = games.find((g) => g.id === gameId);
        if (match) return { success: true, data: match };
      }
    }

    return {
      success: false,
      error: new DatabaseError('Saved game not found', null),
    };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

/**
 * Deletes a saved game, enforcing student ownership.
 */
export async function deleteSavedGame(
  gameId: string,
  studentProfileId: string
): Promise<Result<void>> {
  try {
    const admin = createSupabaseAdmin();

    const { error } = await admin
      .from('saved_games')
      .delete()
      .eq('id', gameId)
      .eq('student_id', studentProfileId);

    if (!error) {
      return { success: true, data: undefined };
    }

    // Fallback: Delete from student_profiles.notes
    const { data: profile } = await admin
      .from('student_profiles')
      .select('notes')
      .eq('id', studentProfileId)
      .maybeSingle();

    const existingGames = parseGamesFromNotes(profile?.notes);
    const updatedGames = existingGames.filter((g) => g.id !== gameId);
    const newNotes = serializeGamesToNotes(profile?.notes, updatedGames);

    await admin
      .from('student_profiles')
      .update({ notes: newNotes, updated_at: new Date().toISOString() })
      .eq('id', studentProfileId);

    return { success: true, data: undefined };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}
