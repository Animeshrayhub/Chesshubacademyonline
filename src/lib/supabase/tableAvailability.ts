/**
 * Remembers (per server instance, for a few minutes) that an OPTIONAL table does not exist, so hot
 * paths stop paying for a database round trip that is guaranteed to fail. After the window the
 * table is tried again, so applying a missing migration takes effect on its own.
 */
const RECHECK_AFTER_MS = 5 * 60 * 1000;
const missingUntil = new Map<string, number>();

type DbErrorLike = { code?: string | null; message?: string | null } | null | undefined;

/** True for PostgREST / Postgres "this table does not exist" errors. */
export function isMissingTableError(error: DbErrorLike): boolean {
  if (!error) return false;
  if (error.code === 'PGRST205' || error.code === '42P01') return true;
  return /could not find the table|relation ".*" does not exist/i.test(error.message || '');
}

/** Call with the `error` from a query; marks the table missing only for "table does not exist". */
export function noteTableError(table: string, error: DbErrorLike): void {
  if (isMissingTableError(error)) missingUntil.set(table, Date.now() + RECHECK_AFTER_MS);
}

export function isTableKnownMissing(table: string): boolean {
  const until = missingUntil.get(table);
  if (until === undefined) return false;
  if (Date.now() >= until) {
    missingUntil.delete(table);
    return false;
  }
  return true;
}

/** Test helper. */
export function resetTableAvailability(): void {
  missingUntil.clear();
}
