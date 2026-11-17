/**
 * Tests the signup-trigger migration on a real Postgres engine (PGlite, in-process,
 * no network). It first proves the OLD trigger lets user-supplied metadata create an
 * ADMIN, then applies the new migration and proves it no longer can, while existing
 * rows and server-provisioned roles are preserved.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');
const oldFn = fs.readFileSync(path.join(root, 'supabase/rollbacks/20261117120000_secure_signup_trigger_role.down.sql'), 'utf8');
const newFn = fs.readFileSync(path.join(root, 'supabase/migrations/20261117120000_secure_signup_trigger_role.sql'), 'utf8');

// Minimal stand-ins for the tables the trigger writes (column names as in production migrations).
const schema = `
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_app_meta_data jsonb default '{}', raw_user_meta_data jsonb default '{}');
  create table public.users (id uuid primary key, username text, password text, email text, first_name text, last_name text, role text, is_active boolean);
  create table public.coach_profiles (id uuid primary key, user_id uuid, title text, whatsapp text, languages jsonb, experience_years int, bio text);
  create table public.student_profiles (id uuid primary key, user_id uuid, age int, level text, parent_name text, parent_whatsapp text, joined_date date, notes text);
`;
const trigger = `create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_auth_user();`;

const signup = (db: PGlite, id: string, app: object, meta: object) =>
  db.query(`insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values ($1, $2, $3, $4)`, [
    id, `${id.slice(0, 4)}@t.test`, JSON.stringify(app), JSON.stringify(meta),
  ]);
const roleOf = async (db: PGlite, id: string) =>
  ((await db.query<{ role: string }>(`select role from public.users where id = $1`, [id])).rows[0] || {}).role;

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('handle_new_auth_user signup trigger', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(schema);
    await db.exec(oldFn);
    await db.exec(trigger);
    // Existing accounts created before the fix (one admin, one coach, one student).
    await signup(db, ID(1), { role: 'ADMIN' }, {});
    await signup(db, ID(2), { role: 'COACH' }, {});
    await signup(db, ID(3), {}, {});
  });

  it('BEFORE the fix: user-supplied metadata role=ADMIN creates an ADMIN (the vulnerability)', async () => {
    await signup(db, ID(10), {}, { role: 'ADMIN' });
    expect(await roleOf(db, ID(10))).toBe('ADMIN');
  });

  it('applies the migration cleanly on top of the old function', async () => {
    await db.exec(newFn);
    const def = await db.query<{ src: string }>(`select prosrc as src from pg_proc where proname = 'handle_new_auth_user'`);
    expect(def.rows[0].src).toContain('raw_app_meta_data');
    expect(def.rows[0].src).not.toContain("raw_user_meta_data->>'role'");
  });

  it('AFTER: signup with user metadata role=ADMIN becomes STUDENT with a student profile', async () => {
    await signup(db, ID(11), {}, { role: 'ADMIN' });
    expect(await roleOf(db, ID(11))).toBe('STUDENT');
    const sp = await db.query(`select 1 from public.student_profiles where id = $1`, [ID(11)]);
    expect(sp.rows).toHaveLength(1);
  });

  it('AFTER: signup with user metadata role=COACH becomes STUDENT (no coach profile)', async () => {
    await signup(db, ID(12), {}, { role: 'COACH' });
    expect(await roleOf(db, ID(12))).toBe('STUDENT');
    const cp = await db.query(`select 1 from public.coach_profiles where id = $1`, [ID(12)]);
    expect(cp.rows).toHaveLength(0);
  });

  it('AFTER: server-provisioned roles in app_metadata still work (admin.createUser path)', async () => {
    await signup(db, ID(13), { role: 'COACH' }, { title: 'IM' });
    expect(await roleOf(db, ID(13))).toBe('COACH');
    const cp = await db.query<{ title: string }>(`select title from public.coach_profiles where id = $1`, [ID(13)]);
    expect(cp.rows[0].title).toBe('IM');
    await signup(db, ID(14), { role: 'admin' }, {});
    expect(await roleOf(db, ID(14))).toBe('ADMIN');
  });

  it('AFTER: an unknown app_metadata role falls back to STUDENT', async () => {
    await signup(db, ID(15), { role: 'SUPERUSER' }, {});
    expect(await roleOf(db, ID(15))).toBe('STUDENT');
  });

  it('existing accounts are untouched by the migration', async () => {
    expect(await roleOf(db, ID(1))).toBe('ADMIN');
    expect(await roleOf(db, ID(2))).toBe('COACH');
    expect(await roleOf(db, ID(3))).toBe('STUDENT');
    // The pre-fix escalated row is also left as-is: the migration never rewrites data.
    expect(await roleOf(db, ID(10))).toBe('ADMIN');
  });
});
