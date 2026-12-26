import type { Competitor, CompetitorState, Outcome, Snapshot, SummaryStatus } from '../../contract/index.ts';
import type { Db } from './db.ts';
import { callsToday } from './summaries.ts';

interface CompetitorRow {
  id: string;
  listed: boolean | null;
  was_listed: boolean;
  last_checked_at: Date | null;
  changed_recently: boolean;
}

export async function listCompetitors(db: Db): Promise<Competitor[]> {
  const rows = await db<CompetitorRow[]>`
    SELECT id, listed, current_revision_id IS NOT NULL AS was_listed, last_checked_at,
      coalesce(last_change_at > now() - interval '24 hours', false) AS changed_recently
    FROM competitors WHERE removed_at IS NULL ORDER BY id`;
  return rows.map((row) => ({
    id: row.id,
    state: stateOf(row),
    lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
    changedInLast24h: row.changed_recently,
  }));
}

function stateOf({ listed, was_listed }: CompetitorRow): CompetitorState {
  if (listed === null) return 'awaiting_first_check';
  if (listed) return 'listed';
  return was_listed ? 'delisted' : 'never_seen';
}

/** Returns false when the competitor is already tracked. A removed one comes back with its history. */
export async function addCompetitor(db: Db, id: string): Promise<boolean> {
  const rows = await db`
    INSERT INTO competitors (id) VALUES (${id})
    ON CONFLICT (id) DO UPDATE SET removed_at = NULL, next_check_at = now()
      WHERE competitors.removed_at IS NOT NULL
    RETURNING id`;
  return rows.length > 0;
}

export async function removeCompetitor(db: Db, id: string): Promise<boolean> {
  const result = await db`UPDATE competitors SET removed_at = now() WHERE id = ${id} AND removed_at IS NULL`;
  return result.count > 0;
}

export async function isTracked(db: Db, id: string): Promise<boolean> {
  return (await db`SELECT 1 FROM competitors WHERE id = ${id} AND removed_at IS NULL`).length > 0;
}

interface SnapshotRow {
  id: string;
  checked_at: Date;
  outcome: Outcome;
  detail: string | null;
  title: string | null;
  tagline: string | null;
  price: string | null;
  description: string | null;
  summary: string | null;
  summary_status: 'pending' | 'ready' | 'failed' | null;
  attempts: number | null;
}

export interface Page {
  limit: number;
  before?: string | undefined;
}

export async function timeline(db: Db, id: string, page: Page, dailyCap: number): Promise<Snapshot[]> {
  const [used, rows] = await Promise.all([
    callsToday(db),
    db<SnapshotRow[]>`
      SELECT k.id, k.checked_at, k.outcome, k.detail, r.title, r.tagline, r.price, r.description,
        c.summary, c.summary_status, c.attempts
      FROM checks k
      LEFT JOIN revisions r ON r.id = k.revision_id
      LEFT JOIN changes c ON c.id = k.change_id
      WHERE k.competitor_id = ${id} ${page.before ? db`AND k.id < ${page.before}` : db``}
      ORDER BY k.id DESC LIMIT ${page.limit}`,
  ]);
  return rows.map((row) => ({
    id: row.id,
    fetchedAt: row.checked_at.toISOString(),
    outcome: row.outcome,
    detail: row.detail,
    title: row.title,
    tagline: row.tagline,
    price: row.price,
    description: row.description,
    changed: row.outcome === 'changed',
    summary: row.summary,
    summaryStatus: summaryStatusOf(row, used >= dailyCap),
  }));
}

/** "capped" is derived, not stored: it stops being true at midnight UTC without any update. */
function summaryStatusOf(row: SnapshotRow, capReached: boolean): SummaryStatus {
  if (row.summary_status === null) return 'not_needed';
  if (row.summary_status !== 'pending') return row.summary_status;
  if (capReached) return 'capped';
  return row.attempts ? 'retrying' : 'pending';
}
