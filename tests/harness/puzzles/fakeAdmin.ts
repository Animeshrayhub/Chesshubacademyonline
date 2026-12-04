// Stands in for `@/lib/supabase/admin`: the real puzzle code runs against an in-memory database.
import { fakeAdmin } from '../../unit/puzzles/_fakeAdmin';

export function createSupabaseAdmin() {
  return fakeAdmin;
}
