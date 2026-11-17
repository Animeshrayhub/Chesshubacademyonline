import { describe, it, expect, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));

import { resolveTrustedRole } from '@/lib/supabase/auth';
import { safeEqual } from '@/lib/security/safeCompare';

describe('resolveTrustedRole (role only from server-controlled app_metadata)', () => {
  it.each([
    ['ADMIN', 'ADMIN'],
    ['admin', 'ADMIN'],
    [' Coach ', 'COACH'],
    ['STUDENT', 'STUDENT'],
  ])('accepts known role %j -> %s', (input, expected) => {
    expect(resolveTrustedRole(input)).toBe(expected);
  });

  it.each([undefined, null, '', 'SUPERUSER', 'root', 42, { role: 'ADMIN' }, ['ADMIN']])(
    'falls back to STUDENT for %j',
    (input) => {
      expect(resolveTrustedRole(input)).toBe('STUDENT');
    }
  );
});

describe('safeEqual (constant-time secret comparison)', () => {
  it('matches identical secrets', () => {
    expect(safeEqual('s3cr3t-value', 's3cr3t-value')).toBe(true);
  });
  it('rejects different secrets and different lengths', () => {
    expect(safeEqual('s3cr3t-value', 's3cr3t-valuX')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
  it('never matches empty or missing values (an unset secret must not authorize)', () => {
    expect(safeEqual('', '')).toBe(false);
    expect(safeEqual(undefined, undefined)).toBe(false);
    expect(safeEqual(null, 'x')).toBe(false);
    expect(safeEqual('x', '')).toBe(false);
  });
});
