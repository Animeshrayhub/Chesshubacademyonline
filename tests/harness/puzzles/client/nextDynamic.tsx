import React, { Suspense, lazy } from 'react';

/** The part of `next/dynamic` the trainer uses: load a component lazily on the client. */
export default function dynamic(loader: () => Promise<any>, _options?: unknown) {
  const Lazy = lazy(() => loader().then((m: any) => ({ default: m && m.default ? m.default : m })));
  return function Dynamic(props: any) {
    return (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    );
  };
}
