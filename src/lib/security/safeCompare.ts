import crypto from 'node:crypto';

/**
 * Constant-time string comparison for secrets (cron keys, signatures, HMACs).
 * Returns false for empty or missing values, so an unset secret never matches.
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}
