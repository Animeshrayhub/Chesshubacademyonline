import React from 'react';
import { createRoot } from 'react-dom/client';
import StudentPuzzleTrainer from '@/features/student/StudentPuzzleTrainer';

// Every request the screen makes to the puzzle API, so a test can inspect what the browser was sent.
const log: Array<{ url: string; body: any; response: string }> = ((window as any).__api = []);
const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const res = await realFetch(input, init);
  try {
    const url = typeof input === 'string' ? input : (input as Request).url || String(input);
    if (url.includes('/api/puzzles/')) {
      const text = await res.clone().text();
      log.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null, response: text });
    }
  } catch {
    /* logging only */
  }
  return res;
};

createRoot(document.getElementById('root')!).render(<StudentPuzzleTrainer />);
