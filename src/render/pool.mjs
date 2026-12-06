// Runs the per-group diagram work a few at a time. The layout engine is a separate
// process per diagram and uses one core, so groups can be laid out side by side.
// The result is what a one-at-a-time run gives: results in the order of the items,
// and when something fails, the failure of the earliest item, as if the later ones
// had never started.

import { availableParallelism } from 'node:os';

export const MAX_JOBS = 64;

/** How many diagrams to lay out at once when --jobs is not given: one core left free, at most 8. */
export function defaultJobs() {
  return Math.max(1, Math.min(availableParallelism() - 1, 8));
}

/** Read --jobs. Fails with a plain message on anything but a whole number from 1 to MAX_JOBS. */
export function readJobs(value, fail) {
  if (value === undefined) return defaultJobs();
  const n = Number(value);
  if (!/^\d+$/.test(String(value).trim()) || !Number.isInteger(n) || n < 1 || n > MAX_JOBS) fail(`--jobs must be a whole number from 1 to ${MAX_JOBS}: how many diagrams to lay out at once.`);
  return n;
}

/**
 * @param items   what to work on
 * @param jobs    how many at once (1 = one after the other)
 * @param work    async (item, signal, index) => result. `signal` is aborted when the work is no longer wanted.
 * @param o.abandon  (item) => void, called for every item after the one that failed, and for every item under way at an
 *                   interrupt, to remove what it wrote: a one-at-a-time run would not have started it
 * @returns the results, in the order of the items
 */
export async function inOrder(items, jobs, work, { abandon = () => {} } = {}) {
  const results = new Array(items.length);
  const running = new Map(); // index -> AbortController
  let next = 0;
  let cut = items.length; // the earliest item that failed
  let failure = null;
  const stopAfter = (limit) => { for (const [i, c] of running) if (i > limit) c.abort(); };
  // Ctrl-C and a polite kill: stop every engine, remove what was half-written, leave.
  const onSignal = (name, code) => () => {
    for (const [i, c] of running) { c.abort(); try { abandon(items[i]); } catch { /* best effort */ } }
    process.exit(code);
  };
  const onInt = onSignal('SIGINT', 130); const onTerm = onSignal('SIGTERM', 143);
  process.once('SIGINT', onInt); process.once('SIGTERM', onTerm);
  try {
    await new Promise((done) => {
      const pump = () => {
        while (running.size < jobs && next < cut && next < items.length) {
          const i = next++;
          const control = new AbortController();
          running.set(i, control);
          Promise.resolve().then(() => work(items[i], control.signal, i)).then(
            (value) => { results[i] = value; },
            (err) => {
              if (control.signal.aborted) return;
              if (i < cut) { cut = i; failure = err; stopAfter(i); }
            },
          ).then(() => { running.delete(i); pump(); });
        }
        if (running.size === 0) done();
      };
      pump();
    });
  } finally {
    process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onTerm);
  }
  if (failure) {
    for (let i = cut + 1; i < next; i++) { try { abandon(items[i]); } catch { /* best effort */ } }
    throw failure;
  }
  return results;
}
