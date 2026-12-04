/**
 * Browser storage that can never throw.
 *
 * Some browsers refuse site storage altogether (Chrome with "Block all cookies", Safari private
 * browsing, some in-app browsers, sandboxed frames). In those browsers merely *touching*
 * `window.localStorage` throws a SecurityError. Read during a React render, that throw takes the whole
 * page down with "Application error: a client-side exception has occurred".
 *
 * Everything stored here is a harmless preference (board theme, panel sizes, ...), so when storage is
 * unavailable the right behaviour is simply to use the default and carry on.
 */

function area(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // SecurityError: site data is blocked
  }
}

/** The stored value, or null when there is none or storage is unavailable. Never throws. */
export function safeGetItem(key: string): string | null {
  try {
    return area()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Stores a value. Returns false (and does nothing) when storage is unavailable or full. Never throws. */
export function safeSetItem(key: string, value: string): boolean {
  try {
    const s = area();
    if (!s) return false;
    s.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
