import { db } from '../../unit/classroom/_fakeDb';

/** Stand-in for the service-role Supabase client: an in-memory database. */
export function createSupabaseAdmin() {
  return db;
}
