-- ============================================================================
-- ROLLBACK for 20261117120000_secure_signup_trigger_role.sql
-- Restores the previous handle_new_auth_user() body verbatim (from
-- 20260710000002_database_schema_v2.sql).
-- WARNING: this re-opens the signup role-escalation vulnerability. Use only if the
-- new function breaks account creation, and keep public signup DISABLED meanwhile.
-- Kept outside supabase/migrations so the CLI never applies it automatically.
-- ============================================================================

create or replace function public.handle_new_auth_user()
returns trigger as $$
declare
  user_role text;
begin
  user_role := upper(coalesce(
    new.raw_app_meta_data->>'role',
    new.raw_user_meta_data->>'role',
    'STUDENT'
  ));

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
$$ language plpgsql security definer;
