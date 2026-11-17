/**
 * Regression tests for src/lib/auth.ts signIn(): roles must come from the database
 * record (or server-set app_metadata when a record has to be created), never from the
 * email address or user-editable user_metadata.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, any>;
const state: { authUser: Row | null; profiles: Row[]; inserted: Row[] } = { authUser: null, profiles: [], inserted: [] };

function usersTable() {
  const filters: Array<[string, any]> = [];
  const api: any = {
    select: () => api,
    eq: (col: string, val: any) => { filters.push([col, val]); return api; },
    maybeSingle: async () => ({ data: state.profiles.find((p) => filters.every(([c, v]) => p[c] === v)) ?? null, error: null }),
    insert: (row: Row) => {
      state.inserted.push(row);
      state.profiles.push(row);
      return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
    },
    update: () => ({ eq: async () => ({ data: null, error: null }) }),
  };
  return api;
}

const fakeClient = () => ({
  auth: {
    signInWithPassword: async () =>
      state.authUser
        ? { data: { user: state.authUser, session: { access_token: 'a', refresh_token: 'r', expires_in: 3600 } }, error: null }
        : { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } },
    signOut: async () => ({ error: null }),
  },
  from: (table: string) => (table === 'users' ? usersTable() : usersTable()),
});

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('@/lib/supabase/clientWrapper', () => ({ createClient: () => fakeClient() }));
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdmin: () => fakeClient() }));
vi.mock('@/lib/securityAudit', () => ({ recordSecurityAuditEvent: async () => {} }));

import { signIn } from '@/lib/auth';

const profile = (id: string, email: string, role: string): Row => ({
  id, email, username: email.split('@')[0], first_name: 'T', last_name: 'U', role, is_active: true,
});

beforeEach(() => {
  state.authUser = null;
  state.profiles = [];
  state.inserted = [];
});

describe('signIn role resolution', () => {
  it('an email starting with "admin@" does NOT grant ADMIN; the DB role wins', async () => {
    state.authUser = { id: 'u1', email: 'admin@family.test', app_metadata: {}, user_metadata: { role: 'ADMIN' } };
    state.profiles = [profile('u1', 'admin@family.test', 'STUDENT')];
    const res = await signIn('admin@family.test', 'pw');
    expect(res.success).toBe(true);
    expect((res as any).user.role).toBe('student');
  });

  it('an email starting with "coach@" does NOT grant COACH', async () => {
    state.authUser = { id: 'u2', email: 'coach@family.test', app_metadata: {}, user_metadata: {} };
    state.profiles = [profile('u2', 'coach@family.test', 'STUDENT')];
    const res = await signIn('coach@family.test', 'pw');
    expect((res as any).user.role).toBe('student');
  });

  it('previously hard-coded addresses also follow their DB role (no lock-out, no override)', async () => {
    state.authUser = { id: 'u3', email: 'royduguu786@gmail.com', app_metadata: { role: 'ADMIN' }, user_metadata: {} };
    state.profiles = [profile('u3', 'royduguu786@gmail.com', 'ADMIN')];
    expect(((await signIn('royduguu786@gmail.com', 'pw')) as any).user.role).toBe('admin');

    state.profiles = [profile('u3', 'royduguu786@gmail.com', 'COACH')];
    expect(((await signIn('royduguu786@gmail.com', 'pw')) as any).user.role).toBe('coach');
  });

  it('a missing profile is created from app_metadata only; user_metadata.role=ADMIN is ignored', async () => {
    state.authUser = { id: 'u4', email: 'admin-x@evil.test', app_metadata: {}, user_metadata: { role: 'ADMIN' } };
    const res = await signIn('admin-x@evil.test', 'pw');
    expect((res as any).user.role).toBe('student');
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0].role).toBe('STUDENT');
  });

  it('a missing profile for a server-provisioned coach (app_metadata.role=COACH) is created as COACH', async () => {
    state.authUser = { id: 'u5', email: 'new-coach@academy.test', app_metadata: { role: 'COACH' }, user_metadata: {} };
    const res = await signIn('new-coach@academy.test', 'pw');
    expect((res as any).user.role).toBe('coach');
    expect(state.inserted[0].role).toBe('COACH');
  });

  it('an unrecognised DB role is refused instead of being guessed from the email', async () => {
    state.authUser = { id: 'u6', email: 'admin@weird.test', app_metadata: {}, user_metadata: {} };
    state.profiles = [profile('u6', 'admin@weird.test', 'SUPERUSER')];
    const res = await signIn('admin@weird.test', 'pw');
    expect(res.success).toBe(false);
  });

  it('wrong credentials still fail', async () => {
    state.authUser = null;
    const res = await signIn('anyone@test.test', 'bad');
    expect(res.success).toBe(false);
  });
});
