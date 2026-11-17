/**
 * Shared fixtures for the isolated security tests. All values are fake and local.
 */
import crypto from 'node:crypto';

export const TEST_JWT_SECRET = 'local-test-secret-not-used-anywhere-else-0123456789abcdef';
export const WRONG_SECRET = 'attacker-guessed-secret-0123456789abcdef-0123456789abcdef';

const b64url = (input) =>
  Buffer.from(typeof input === 'string' ? input : JSON.stringify(input))
    .toString('base64')
    .replace(/=+$/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

export function signJwt(payload, secret = TEST_JWT_SECRET, header = { alg: 'HS256', typ: 'JWT' }) {
  const head = b64url(header);
  const body = b64url(payload);
  if (header.alg === 'none') return `${head}.${body}.`;
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

/** Strict HS256 verification + expiry, like Supabase Auth / PostgREST. */
export function verifyJwt(token, secret = TEST_JWT_SECRET) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[2]) return null;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (header.alg !== 'HS256') return null;
  const expected = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  if (typeof payload.exp === 'number' && payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}

const now = () => Math.floor(Date.now() / 1000);

export const ANON_KEY = signJwt({ iss: 'supabase', role: 'anon', iat: now(), exp: now() + 10 * 365 * 86400 });
export const SERVICE_ROLE_KEY = signJwt({ iss: 'supabase', role: 'service_role', iat: now(), exp: now() + 10 * 365 * 86400 });

export const IDS = {
  admin: '11111111-1111-4111-8111-111111111111',
  coach: '22222222-2222-4222-8222-222222222222',
  student: '33333333-3333-4333-8333-333333333333',
  // Exists in Auth but has NO public.users row; tries to self-assign ADMIN via
  // user-editable user_metadata and an "admin" email.
  metaEscalator: '44444444-4444-4444-8444-444444444444',
  // Exists in Auth with server-set app_metadata role COACH, no public.users row yet
  // (legitimate server-provisioned account that must keep working).
  provisionedCoach: '55555555-5555-4555-8555-555555555555',
  // Legit user whose email starts with "admin@" but whose DB role is STUDENT.
  adminPrefixStudent: '66666666-6666-4666-8666-666666666666',
};

export const USERS = [
  { id: IDS.admin, email: 'owner-admin@example.test', password: 'Pw-admin-1!', app_metadata: { role: 'ADMIN' }, user_metadata: {} },
  { id: IDS.coach, email: 'coach-one@example.test', password: 'Pw-coach-1!', app_metadata: { role: 'COACH' }, user_metadata: {} },
  { id: IDS.student, email: 'student-one@example.test', password: 'Pw-student-1!', app_metadata: {}, user_metadata: {} },
  { id: IDS.metaEscalator, email: 'admin-escalator@example.test', password: 'Pw-esc-1!', app_metadata: {}, user_metadata: { role: 'ADMIN' } },
  { id: IDS.provisionedCoach, email: 'new-coach@example.test', password: 'Pw-newcoach-1!', app_metadata: { role: 'COACH' }, user_metadata: { first_name: 'New', last_name: 'Coach' } },
  { id: IDS.adminPrefixStudent, email: 'admin@student-family.test', password: 'Pw-prefix-1!', app_metadata: {}, user_metadata: { role: 'ADMIN' } },
];

const profile = (id, email, role, first, last) => ({
  id, email, username: email.split('@')[0], first_name: first, last_name: last, role, is_active: true, password: '__auth_managed__',
});

export const PROFILES = [
  profile(IDS.admin, 'owner-admin@example.test', 'ADMIN', 'Owner', 'Admin'),
  profile(IDS.coach, 'coach-one@example.test', 'COACH', 'Coach', 'One'),
  profile(IDS.student, 'student-one@example.test', 'STUDENT', 'Student', 'One'),
  profile(IDS.adminPrefixStudent, 'admin@student-family.test', 'STUDENT', 'Prefix', 'Student'),
];

export const CLASS_ID = '77777777-7777-4777-8777-777777777777';

/** Extra tables served by the fake PostgREST (read-only fixtures for authorization checks). */
export const TABLES = {
  classes: [{ id: CLASS_ID, coach_id: 'cp-coach-one', status: 'SCHEDULED', zoom_join_url: 'https://zoom.us/j/12345678901', archived_at: null }],
  coach_profiles: [{ id: 'cp-coach-one', user_id: IDS.coach }],
  student_profiles: [
    { id: 'sp-student-one', user_id: IDS.student },
    { id: 'sp-prefix-student', user_id: IDS.adminPrefixStudent },
  ],
  class_students: [{ id: 'cs-1', class_id: CLASS_ID, student_id: 'sp-student-one', archived_at: null }],
  live_sessions: [],
  certificates: [
    { id: 'cert-1', student_id: IDS.student, file_url: 'certs/student-one.pdf' },
    { id: 'cert-2', student_id: IDS.adminPrefixStudent, file_url: 'certs/someone-else.pdf' },
  ],
};

export function accessToken(userId, { secret = TEST_JWT_SECRET, expiresIn = 3600, extra = {}, alg = 'HS256' } = {}) {
  const user = USERS.find((u) => u.id === userId);
  return signJwt(
    {
      sub: userId,
      email: user?.email || 'unknown@example.test',
      role: 'authenticated',
      aud: 'authenticated',
      app_metadata: user?.app_metadata || {},
      user_metadata: user?.user_metadata || {},
      iat: now(),
      exp: now() + expiresIn,
      ...extra,
    },
    secret,
    { alg, typ: 'JWT' }
  );
}

export function makeSession(user) {
  return {
    access_token: accessToken(user.id),
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: now() + 3600,
    refresh_token: crypto.randomBytes(16).toString('hex'),
    user: { ...user, password: undefined, aud: 'authenticated', role: 'authenticated' },
  };
}
