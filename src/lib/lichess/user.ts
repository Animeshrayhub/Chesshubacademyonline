import { createSupabaseAdmin } from '../supabase/admin';

export interface LichessPublicStats {
  username: string;
  url: string;
  title?: string | null;
  online?: boolean;
  ratings: {
    rapid: number | null;
    blitz: number | null;
    bullet: number | null;
    classical: number | null;
    puzzle: number | null;
  };
  gamesCount: number;
  stats?: {
    win?: number;
    loss?: number;
    draw?: number;
  };
  lastSync: string;
}

/**
 * Fetches public student Lichess profile ratings and statistics from official Lichess API.
 * Never requires user password or private scopes.
 */
export async function fetchLichessPublicProfile(username: string): Promise<LichessPublicStats | null> {
  if (!username || !username.trim()) return null;
  const cleanUser = username.trim().replace(/^@/, '');

  try {
    const res = await fetch(`https://lichess.org/api/user/${encodeURIComponent(cleanUser)}`, {
      headers: {
        Accept: 'application/json',
        ...(process.env.LICHESS_API_TOKEN
          ? { Authorization: `Bearer ${process.env.LICHESS_API_TOKEN}` }
          : {}),
      },
      next: { revalidate: 300 }, // Cache for 5 mins
    });

    if (!res.ok) {
      return null;
    }

    const data = await res.json();

    return {
      username: data.username || cleanUser,
      url: data.url || `https://lichess.org/@/${cleanUser}`,
      title: data.title || null,
      online: Boolean(data.online),
      ratings: {
        rapid: data.perfs?.rapid?.rating ?? null,
        blitz: data.perfs?.blitz?.rating ?? null,
        bullet: data.perfs?.bullet?.rating ?? null,
        classical: data.perfs?.classical?.rating ?? null,
        puzzle: data.perfs?.puzzle?.rating ?? null,
      },
      gamesCount: data.count?.all ?? 0,
      stats: data.count
        ? {
            win: data.count.win ?? 0,
            loss: data.count.loss ?? 0,
            draw: data.count.draw ?? 0,
          }
        : undefined,
      lastSync: new Date().toISOString(),
    };
  } catch (err) {
    console.error('[fetchLichessPublicProfile] Upstream error:', err);
    return null;
  }
}

/**
 * Fetches recent games for a Lichess user in PGN format.
 */
export async function fetchLichessUserRecentGames(
  username: string,
  limit = 5,
  accessToken?: string
): Promise<Array<{ id: string; pgn: string; opponent: string; result: string; date?: string; speed?: string }>> {
  if (!username) return [];
  const cleanUser = username.trim().replace(/^@/, '');

  try {
    const token = accessToken || process.env.LICHESS_API_TOKEN;
    const res = await fetch(
      `https://lichess.org/api/games/user/${encodeURIComponent(cleanUser)}?max=${limit}&pgnInJson=true&opening=true`,
      {
        headers: {
          Accept: 'application/x-ndjson',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      }
    );

    if (!res.ok) return [];

    const text = await res.text();
    const lines = text.split('\n').filter(Boolean);
    const games: Array<{ id: string; pgn: string; opponent: string; result: string; date?: string; speed?: string }> = [];

    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        const white = parsed.players?.white?.user?.name || 'White';
        const black = parsed.players?.black?.user?.name || 'Black';
        const isUserWhite = white.toLowerCase() === cleanUser.toLowerCase();
        const opponent = isUserWhite ? black : white;
        
        let result = '*';
        if (parsed.winner === 'white') result = '1-0';
        else if (parsed.winner === 'black') result = '0-1';
        else if (parsed.status === 'draw' || parsed.status === 'stalemate') result = '1/2-1/2';

        games.push({
          id: parsed.id || String(Date.now()),
          pgn: parsed.pgn || '',
          opponent,
          result,
          date: parsed.createdAt ? new Date(parsed.createdAt).toLocaleDateString() : undefined,
          speed: parsed.speed,
        });
      } catch (e) {
        // Continue parsing next line
      }
    }

    return games;
  } catch (err) {
    console.error('[fetchLichessUserRecentGames] Error:', err);
    return [];
  }
}

/**
 * Stores or updates an authorized Lichess connection server-side.
 * Token is NEVER returned to client.
 */
export async function saveLichessConnection(
  studentProfileId: string,
  lichessUsername: string,
  accessToken?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = createSupabaseAdmin();
    const publicProfile = await fetchLichessPublicProfile(lichessUsername);

    const payload: Record<string, any> = {
      student_id: studentProfileId,
      lichess_username: lichessUsername.trim(),
      connected_at: new Date().toISOString(),
      last_sync_at: new Date().toISOString(),
      ratings: publicProfile?.ratings || {},
      stats: publicProfile?.stats || {},
    };

    if (accessToken) {
      payload.access_token = accessToken;
    }

    const { error } = await admin
      .from('student_lichess_connections')
      .upsert(payload, { onConflict: 'student_id' });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save connection' };
  }
}

/**
 * Retrieves the connection status without ever returning the token.
 */
export async function getLichessConnectionStatus(
  studentProfileId: string
): Promise<{ connected: boolean; username?: string; connectedAt?: string; ratings?: any; stats?: any }> {
  try {
    const admin = createSupabaseAdmin();
    const { data } = await admin
      .from('student_lichess_connections')
      .select('lichess_username, connected_at, ratings, stats')
      .eq('student_id', studentProfileId)
      .maybeSingle();

    if (!data) return { connected: false };

    return {
      connected: true,
      username: data.lichess_username,
      connectedAt: data.connected_at,
      ratings: data.ratings,
      stats: data.stats,
    };
  } catch {
    return { connected: false };
  }
}

/**
 * Disconnects and deletes the student's Lichess connection and stored token.
 */
export async function disconnectLichess(studentProfileId: string): Promise<boolean> {
  try {
    const admin = createSupabaseAdmin();
    const { error } = await admin
      .from('student_lichess_connections')
      .delete()
      .eq('student_id', studentProfileId);

    return !error;
  } catch {
    return false;
  }
}

// Backward-compatibility aliases for existing actions
export const fetchLichessUserProfile = fetchLichessPublicProfile;
export const fetchLichessUserGames = fetchLichessUserRecentGames;

