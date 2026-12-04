import { afterEach, describe, expect, it } from 'vitest';
import { safeGetItem, safeSetItem } from '@/lib/safeStorage';

/**
 * Regression: in a browser that blocks site data, merely touching `window.localStorage` throws a
 * SecurityError. The classroom read it while rendering, so the coach saw
 * "Application error: a client-side exception has occurred" and could not enter the class.
 */
const g = globalThis as any;
const original = g.window;
afterEach(() => {
  if (original === undefined) delete g.window;
  else g.window = original;
});

function fakeStore(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => { data[k] = v; },
  };
}

describe('safeStorage', () => {
  it('reads and writes normally when storage works', () => {
    g.window = { localStorage: fakeStore({ a: '1' }) };
    expect(safeGetItem('a')).toBe('1');
    expect(safeGetItem('missing')).toBeNull();
    expect(safeSetItem('b', '2')).toBe(true);
    expect(safeGetItem('b')).toBe('2');
  });

  it('does not throw when reading window.localStorage itself throws (blocked site data)', () => {
    g.window = {
      get localStorage() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    };
    expect(() => safeGetItem('x')).not.toThrow();
    expect(safeGetItem('x')).toBeNull();
    expect(() => safeSetItem('x', '1')).not.toThrow();
    expect(safeSetItem('x', '1')).toBe(false);
  });

  it('does not throw when getItem / setItem throw (quota exceeded, private mode)', () => {
    g.window = {
      localStorage: {
        getItem: () => { throw new Error('boom'); },
        setItem: () => { throw new DOMException('full', 'QuotaExceededError'); },
      },
    };
    expect(safeGetItem('x')).toBeNull();
    expect(safeSetItem('x', '1')).toBe(false);
  });

  it('is safe during server rendering (no window)', () => {
    delete g.window;
    expect(safeGetItem('x')).toBeNull();
    expect(safeSetItem('x', '1')).toBe(false);
  });
});
