-- ============================================================================
-- SECURITY HOTFIX: signup trigger must not trust user-supplied roles
-- Migration: 20261117120000_secure_signup_trigger_role.sql
-- Status: NOT APPLIED. Requires explicit owner approval before running on production.
--
-- Problem
--   public.handle_new_auth_user() (from 20260710000002_database_schema_v2.sql) set
--   users.role from raw_user_meta_data->>'role'. raw_user_meta_data is supplied by
--   the person signing up (supabase.auth.signUp({ options: { data: { role } } })),
--   so anyone able to sign up could create an ADMIN or COACH account.
--
-- Fix
--   The role is taken ONLY from raw_app_meta_data (writable only with the
--   service-role key, e.g. auth.admin.createUser in server code), and must be one of
--   ADMIN / COACH / STUDENT; anything else becomes STUDENT.
--   Everything else in the function is unchanged.
--
-- Safety
--   * Replaces one function body. No table, column, row, policy or trigger is
--     created, altered or deleted. Existing users and their roles are untouched.
--   * Server-provisioned coaches/admins (auth.admin.createUser with app_metadata.role)
--     behave exactly as before.
--   * Adds SET search_path to the SECURITY DEFINER function (standard hardening).
--
-- BEFORE APPLYING: confirm production still runs the 20260710000002 version:
--   select pg_get_functiondef('public.handle_new_auth_user()'::regprocedure);
-- If its body differs from the original (other than the role line), stop and
-- reconcile first so no production change is lost.
--
-- ROLLBACK: see supabase/rollbacks/20261117120000_secure_signup_trigger_role.down.sql (restores the
-- previous function body verbatim; re-opens the vulnerability, use only if needed).
-- ============================================================================

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_role text;
  user_role text;
begin
  -- SECURITY: only server-controlled app metadata may carry a role.
  requested_role := upper(coalesce(new.raw_app_meta_data->>'role', ''));
  user_role := case
    when requested_role in ('ADMIN', 'COACH', 'STUDENT') then requested_role
    else 'STUDENT'
  end;

  insert into public.users (id, username, password, email, first_name, last_name, role, is_active)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'username', new.email),
    '__auth_managed__',
    new.email,
    coalesce(new.raw_user_meta_data->>'first_name', 'Chess'),
    coalesce(new.raw_user_meta_data->>'last_name', 'Member'),
    user_role,
    true
  );

  -- Pre-populate role profile tables (unchanged)
  if user_role = 'COACH' then
    insert into public.coach_profiles (id, user_id, title, whatsapp, languages, experience_years, bio)
    values (
      new.id,
      new.id,
      coalesce(new.raw_user_meta_data->>'title', 'Grandmaster'),
      coalesce(new.raw_user_meta_data->>'whatsapp', ''),
      coalesce(new.raw_user_meta_data->'languages', '[]'::jsonb),
      coalesce((new.raw_user_meta_data->>'experience_years')::integer, 0),
      coalesce(new.raw_user_meta_data->>'bio', '')
    );
  elsif user_role = 'STUDENT' then
    insert into public.student_profiles (id, user_id, age, level, parent_name, parent_whatsapp, joined_date, notes)
    values (
      new.id,
      new.id,
      coalesce((new.raw_user_meta_data->>'age')::integer, 10),
      coalesce(new.raw_user_meta_data->>'level', 'BEGINNER'),
      coalesce(new.raw_user_meta_data->>'parent_name', 'Parent'),
      coalesce(new.raw_user_meta_data->>'parent_whatsapp', ''),
      coalesce((new.raw_user_meta_data->>'joined_date')::date, current_date),
      coalesce(new.raw_user_meta_data->>'notes', '')
    );
  end if;

  return new;
end;
$$;

comment on function public.handle_new_auth_user() is
  'Creates public.users (+ coach/student profile) for a new auth user. Role is taken only from server-controlled raw_app_meta_data; user-supplied metadata cannot grant ADMIN or COACH.';
