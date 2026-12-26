import { setTimeout as sleep } from 'node:timers/promises';
import { errorText, log } from '../log.ts';
import type { Db } from '../store/db.ts';
import { dueCompetitors, recordCheck } from '../store/history.ts';
import type { Pacer } from './pacer.ts';
import type { FetchListing } from './source.ts';

/** Enough for 4.8 requests/s that all run into the 10 s timeout. */
const MAX_IN_FLIGHT = 50;
const IDLE_MS = 500;

/** Due competitors -> pacer -> source -> database. What is in flight is only in memory: after a crash it is simply still due. */
export async function runPoller(
  db: Db,
  fetchListing: FetchListing,
  pacer: Pacer,
  intervalSeconds: number,
  signal: AbortSignal,
): Promise<void> {
  const inFlight = new Map<string, Promise<void>>();

  const check = async (id: string) => {
    try {
      const reply = await fetchListing(id);
      if (reply.type === 'rate_limited') {
        // Our own pacing problem and not news about the competitor: it stays due and is tried again.
        pacer.pause(reply.retryAfterMs);
        log.warn('rate limited by the source', { id, retryAfterMs: reply.retryAfterMs });
        return;
      }
      const outcome = await recordCheck(db, id, reply, intervalSeconds);
      log.info('checked', { id, outcome });
    } catch (error) {
      log.error('could not record a check', { id, error: errorText(error) });
      await sleep(1000);
    }
  };

  while (!signal.aborted) {
    try {
      // Small batches, so that a competitor added just now does not wait behind a long queue.
      const free = Math.min(5, MAX_IN_FLIGHT - inFlight.size);
      const due = free > 0 ? await dueCompetitors(db, [...inFlight.keys()], free) : [];
      for (const id of due) {
        await pacer.turn(signal);
        inFlight.set(id, check(id).finally(() => inFlight.delete(id)));
      }
      if (due.length === 0) await sleep(IDLE_MS, undefined, { signal });
    } catch (error) {
      if (signal.aborted) break;
      log.error('poller error', { error: errorText(error) });
      await sleep(2000);
    }
  }
  await Promise.all(inFlight.values());
}
