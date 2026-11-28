/**
 * Classroom V2 access control.
 *
 * SECURITY: every classroom server action must prove that the verified caller
 * belongs to the class that owns the session they are acting on. Authenticating
 * (being logged in) is not enough: without this, any logged-in student or coach
 * who learns another class's session id could read its board, post in its chat
 * or move its pieces.
 *
 * Membership rules live in `@/lib/classes/membership` (admins: always; coaches:
 * only the class's assigned coach; students: only if enrolled and not archived).
 */

import { createSupabaseAdmin } from '../supabase/admin';
import { isUserClassMember, type MemberRole } from '../classes/membership';
import { type UserRole } from './types';

const ID_PATTERN = /^[a-z0-9-]{3,64}$/i;

/** Positive-only cache so the extra lookups do not slow down every chess move. */
const MEMBER_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 500;
const memberCache = new Map<string, number>();
/** A session never changes class, so this mapping is safe to keep for the life of the process. */
const sessionClassCache = new Map<string, string>();

function prune<K, V>(map: Map<K, V>) {
  if (map.size <= MAX_CACHE_ENTRIES) return;
  const drop = map.size - MAX_CACHE_ENTRIES / 2;
  let i = 0;
  for (const key of map.keys()) {
    map.delete(key);
    if (++i >= drop) break;
  }
}

/** Test hook: forget everything we cached. */
export function __resetClassroomAccessCache() {
  memberCache.clear();
  sessionClassCache.clear();
}

export type ClassroomAccess =
  | { ok: true; classId: string; sessionId: string }
  | { ok: false; error: string };

/**
 * Resolves the class that owns a live session.
 * Sessions normally live in `live_sessions`; before a coach starts the class the
 * classroom uses the class id itself as the session id, so that is accepted too.
 */
export async function resolveClassIdForSession(sessionId: string): Promise<string | null> {
  if (!sessionId || !ID_PATTERN.test(sessionId)) return null;

  const cached = sessionClassCache.get(sessionId);
  if (cached) return cached;

  const admin = createSupabaseAdmin();
  const { data: session } = await admin
    .from('live_sessions')
    .select('class_id')
    .eq('id', sessionId)
    .maybeSingle();

  let classId: string | null = session?.class_id ?? null;

  if (!classId) {
    const { data: cls } = await admin.from('classes').select('id').eq('id', sessionId).maybeSingle();
    classId = cls?.id ?? null;
  }

  if (classId) {
    sessionClassCache.set(sessionId, classId);
    prune(sessionClassCache);
  }
  return classId;
}

/**
 * Verifies that `auth` may act inside the given session (and, when supplied, class).
 * The class is always derived from the session on the server — a class id sent by
 * the browser is only accepted if it matches.
 */
export async function assertClassroomAccess(
  auth: { userId: string; userRole: UserRole },
  target: { sessionId?: string | null; classId?: string | null }
): Promise<ClassroomAccess> {
  const sessionId = (target.sessionId || target.classId || '').trim();
  const claimedClassId = (target.classId || '').trim();

  if (!auth?.userId || !sessionId || !ID_PATTERN.test(sessionId)) {
    return { ok: false, error: 'Unauthorized' };
  }
  if (claimedClassId && !ID_PATTERN.test(claimedClassId)) {
    return { ok: false, error: 'Unauthorized' };
  }

  let classId: string | null;
  try {
    classId = await resolveClassIdForSession(sessionId);
  } catch {
    return { ok: false, error: 'Unauthorized' };
  }
  if (!classId) return { ok: false, error: 'Classroom session not found.' };
  if (claimedClassId && claimedClassId !== classId) {
    return { ok: false, error: 'Unauthorized' };
  }

  const role = (auth.userRole || 'student').toUpperCase() as MemberRole;
  const cacheKey = `${auth.userId}:${role}:${classId}`;
  const expires = memberCache.get(cacheKey);
  if (expires && expires > Date.now()) {
    return { ok: true, classId, sessionId };
  }

  let allowed = false;
  try {
    allowed = await isUserClassMember(auth.userId, role, classId);
  } catch {
    allowed = false; // fail closed
  }
  if (!allowed) return { ok: false, error: 'Unauthorized' };

  memberCache.set(cacheKey, Date.now() + MEMBER_TTL_MS);
  prune(memberCache);
  return { ok: true, classId, sessionId };
}

/**
 * The auth user id of a class's coach (classes.coach_id may hold either the
 * coach's users.id or coach_profiles.id). Returns null if the class has no coach.
 */
export async function resolveClassCoachUserId(classId: string): Promise<string | null> {
  if (!classId || !ID_PATTERN.test(classId)) return null;
  const admin = createSupabaseAdmin();
  const { data: cls } = await admin.from('classes').select('coach_id').eq('id', classId).maybeSingle();
  if (!cls?.coach_id) return null;
  const { data: profile } = await admin
    .from('coach_profiles')
    .select('user_id')
    .eq('id', cls.coach_id)
    .maybeSingle();
  return profile?.user_id || cls.coach_id;
}
