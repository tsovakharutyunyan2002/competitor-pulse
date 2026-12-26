import { setTimeout as sleep } from 'node:timers/promises';
import { errorText, log } from '../log.ts';
import type { Db } from '../store/db.ts';
import { nextJob, saveFailure, saveSummary, takeCall, type SummaryJob } from '../store/summaries.ts';
import type { Summarize } from './llm.ts';

const MAX_IN_FLIGHT = 3;
const IDLE_MS = 1000;

/** One loop picks the jobs, so that no change can be picked, and paid for, twice. The LLM calls run in parallel. */
export async function runSummarizer(db: Db, summarize: Summarize, dailyCap: number, signal: AbortSignal): Promise<void> {
  const inFlight = new Map<string, Promise<void>>();

  const write = async (job: SummaryJob) => {
    try {
      let summary: string;
      try {
        summary = await summarize(job.before, job.after);
      } catch (error) {
        log.warn('summary attempt failed', { change: job.id, attempt: job.attempts + 1, error: errorText(error) });
        return await saveFailure(db, job);
      }
      await saveSummary(db, job, summary);
    } catch (error) {
      log.error('could not store a summary', { change: job.id, error: errorText(error) });
    }
  };

  while (!signal.aborted) {
    try {
      if (inFlight.size >= MAX_IN_FLIGHT) await Promise.race(inFlight.values());
      const job = await nextJob(db, [...inFlight.keys()]);
      if (job?.reusable) await saveSummary(db, job, job.reusable);
      else if (job && (await takeCall(db, dailyCap))) {
        inFlight.set(job.id, write(job).finally(() => inFlight.delete(job.id)));
      } else await sleep(IDLE_MS, undefined, { signal });
    } catch (error) {
      if (signal.aborted) break;
      log.error('summarizer error', { error: errorText(error) });
      await sleep(2000);
    }
  }
  await Promise.all(inFlight.values());
}
