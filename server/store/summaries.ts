import type { Listing } from '../domain/listing.ts';
import { MAX_ATTEMPTS, retryDelaySeconds } from '../domain/summary.ts';
import type { Db } from './db.ts';

export interface SummaryJob {
  id: string;
  before: Listing;
  after: Listing;
  attempts: number;
  /** The summary of an earlier change with exactly the same content (A/B tests flip back and forth). */
  reusable: string | null;
}

/** The LLM budget is per UTC day. */
const TODAY = `(now() AT TIME ZONE 'utc')::date`;

export async function callsToday(db: Db): Promise<number> {
  const [row] = await db<{ calls: number }[]>`SELECT calls FROM llm_usage WHERE day = ${db.unsafe(TODAY)}`;
  return row?.calls ?? 0;
}

/** Atomically takes one call from today's budget. This is what makes the cap hard. */
export async function takeCall(db: Db, dailyCap: number): Promise<boolean> {
  if (dailyCap <= 0) return false;
  const rows = await db`
    INSERT INTO llm_usage (day, calls) VALUES (${db.unsafe(TODAY)}, 1)
    ON CONFLICT (day) DO UPDATE SET calls = llm_usage.calls + 1 WHERE llm_usage.calls < ${dailyCap}
    RETURNING calls`;
  return rows.length === 1;
}

/** Reusable ones first, because they are free. Then newest first: today's news is worth more than last week's. */
export async function nextJob(db: Db, exclude: string[]): Promise<SummaryJob | null> {
  const [job] = await db<SummaryJob[]>`
    SELECT c.id, c.attempts, to_jsonb(old) AS before, to_jsonb(new) AS after, earlier.summary AS reusable
    FROM changes c
    JOIN competitors k ON k.id = c.competitor_id AND k.removed_at IS NULL
    JOIN revisions old ON old.id = c.from_revision_id
    JOIN revisions new ON new.id = c.to_revision_id
    LEFT JOIN LATERAL (
      SELECT done.summary FROM changes done
      WHERE done.from_revision_id = c.from_revision_id AND done.to_revision_id = c.to_revision_id
        AND done.summary_status = 'ready' LIMIT 1) earlier ON true
    WHERE c.summary_status = 'pending' AND c.next_attempt_at <= now() AND c.id <> ALL(${exclude}::bigint[])
    ORDER BY earlier.summary IS NULL, c.detected_at DESC LIMIT 1`;
  return job ?? null;
}

export async function saveSummary(db: Db, job: SummaryJob, summary: string): Promise<void> {
  await db`UPDATE changes SET summary = ${summary}, summary_status = 'ready' WHERE id = ${job.id}`;
}

export async function saveFailure(db: Db, job: SummaryJob): Promise<void> {
  const attempts = job.attempts + 1;
  await db`
    UPDATE changes SET attempts = ${attempts},
      summary_status = ${attempts >= MAX_ATTEMPTS ? 'failed' : 'pending'},
      next_attempt_at = now() + make_interval(secs => ${retryDelaySeconds(attempts)})
    WHERE id = ${job.id}`;
}
