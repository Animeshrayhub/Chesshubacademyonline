-- ============================================================================================
-- PROPOSED — NOT APPLIED.  Do NOT move this into supabase/migrations/ until it is approved.
-- ============================================================================================
-- Purpose
--   public.class_attendance.status was created as  CHECK (status IN ('PRESENT','ABSENT')).
--   The app records five statuses (PRESENT, LATE, LEFT_EARLY, ABSENT, EXCUSED). Until this runs, the
--   app stores LATE / LEFT_EARLY / EXCUSED as PRESENT / ABSENT with a "[LATE] …" tag at the start of
--   the note (nothing is lost, see src/lib/classes/attendance.ts). After it runs they are stored natively.
--
-- Impact
--   * Changes NO rows. Existing PRESENT / ABSENT rows already satisfy the new rule, so it cannot fail on data.
--   * Takes a brief ACCESS EXCLUSIVE lock on class_attendance (one row per student per class: milliseconds).
--   * RLS policies, indexes, triggers and generated TypeScript types are untouched (status stays text).
--   * Drops whichever CHECK constraint restricts "status" — whatever it is called in production — and
--     adds one named class_attendance_status_check. Safe to re-run.
--
-- Before running: take a backup (Supabase dashboard → Database → Backups, or pg_dump -t public.class_attendance).
--
-- Roll back (only possible while no LATE / LEFT_EARLY / EXCUSED rows exist; otherwise add NOT VALID):
--   alter table public.class_attendance drop constraint class_attendance_status_check;
--   alter table public.class_attendance add constraint class_attendance_status_check
--     check (status in ('PRESENT','ABSENT'));
-- ============================================================================================

begin;

do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.class_attendance'::regclass
      and con.contype  = 'c'
      and pg_get_constraintdef(con.oid) ilike '%status%'
  loop
    execute format('alter table public.class_attendance drop constraint %I', c.conname);
  end loop;
end
$$;

alter table public.class_attendance
  add constraint class_attendance_status_check
  check (status in ('PRESENT', 'ABSENT', 'LATE', 'LEFT_EARLY', 'EXCUSED'));

commit;

-- --------------------------------------------------------------------------------------------
-- OPTIONAL, separate approval, AFTER the block above: turn rows the app saved with a tag into native
-- statuses. Not required — the app reads both forms identically.
--
--   update public.class_attendance
--      set status   = 'LATE',
--          feedback = nullif(btrim(regexp_replace(feedback, '^\[LATE\]\s*', '')), '')
--    where status = 'PRESENT' and feedback ~ '^\[LATE\]';
--   (same for LEFT_EARLY with status 'PRESENT', and EXCUSED with status 'ABSENT')
-- --------------------------------------------------------------------------------------------
