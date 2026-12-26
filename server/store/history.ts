import type { Outcome } from '../../contract/index.ts';
import { judge, type Observation } from '../domain/judge.ts';
import { fingerprint, type Listing } from '../domain/listing.ts';
import type { Db, Tx } from './db.ts';

/** Failed and incomplete checks are repeated sooner than the normal interval. */
const RETRY_SECONDS = 60;

/**
 * Stores one check with everything that follows from it, in one transaction. The
 * summary is only queued here, so an LLM problem can never lose a poll result.
 * Returns null when the competitor was removed while the request was running.
 */
export async function recordCheck(
  db: Db,
  id: string,
  seen: Observation,
  intervalSeconds: number,
): Promise<Outcome | null> {
  const at = new Date();
  return db.begin(async (tx) => {
    const [competitor] = await tx<{ listed: boolean | null; current_revision_id: string | null }[]>`
      SELECT listed, current_revision_id FROM competitors WHERE id = ${id} AND removed_at IS NULL FOR UPDATE`;
    if (!competitor) return null;
    const knownId = competitor.current_revision_id;
    const [known] = await tx<Listing[]>`
      SELECT title, tagline, price, description FROM revisions WHERE id = ${knownId}`;

    const { outcome, detail, listing } = judge(known ?? null, seen);
    const isNew = outcome === 'baseline' || outcome === 'changed';
    const revisionId = listing && isNew ? await saveRevision(tx, id, listing) : knownId;

    let changeId: string | null = null;
    if (outcome === 'changed') {
      const [change] = await tx<{ id: string }[]>`
        INSERT INTO changes ${tx({
          competitor_id: id,
          from_revision_id: knownId,
          to_revision_id: revisionId,
          detected_at: at,
        })} RETURNING id`;
      changeId = change!.id;
    }
    await tx`INSERT INTO checks ${tx({
      checked_at: at,
      competitor_id: id,
      outcome,
      revision_id: listing ? revisionId : null,
      change_id: changeId,
      detail,
    })}`;

    const retry = outcome === 'failed' || outcome === 'incomplete';
    const wait = retry ? Math.min(RETRY_SECONDS, intervalSeconds) : intervalSeconds;
    await tx`UPDATE competitors SET ${tx({
      listed: listing ? true : outcome === 'missing' ? false : competitor.listed,
      current_revision_id: revisionId,
      last_checked_at: at,
      next_check_at: new Date(at.getTime() + wait * 1000),
      ...(changeId && { last_change_at: at }),
    })} WHERE id = ${id}`;
    return outcome;
  });
}

async function saveRevision(tx: Tx, competitorId: string, listing: Listing): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO revisions ${tx({ competitor_id: competitorId, fingerprint: fingerprint(listing), ...listing })}
    ON CONFLICT (competitor_id, fingerprint) DO UPDATE SET fingerprint = excluded.fingerprint
    RETURNING id`;
  return row!.id;
}

/** New competitors first, then the most overdue. When there are too many for the rate limit, all slow down equally. */
export async function dueCompetitors(db: Db, exclude: string[], limit: number): Promise<string[]> {
  const rows = await db<{ id: string }[]>`
    SELECT id FROM competitors
    WHERE removed_at IS NULL AND next_check_at <= now() AND id <> ALL(${exclude})
    ORDER BY (last_checked_at IS NULL) DESC, next_check_at LIMIT ${limit}`;
  return rows.map(({ id }) => id);
}

/** Creates the partitions for this month and the next, and drops the ones past the retention period. */
export async function maintainPartitions(db: Db, historyDays: number): Promise<string[]> {
  const now = new Date();
  const monthStart = (offset: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)).toISOString();
  for (const offset of [0, 1]) {
    const from = monthStart(offset);
    const name = `checks_${from.slice(0, 7).replace('-', '_')}`;
    await db.unsafe(
      `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF checks FOR VALUES FROM ('${from}') TO ('${monthStart(offset + 1)}')`,
    );
  }
  const cutoff = now.getTime() - historyDays * 86_400_000;
  const partitions = await db<{ name: string }[]>`
    SELECT inhrelid::regclass::text AS name FROM pg_inherits WHERE inhparent = 'checks'::regclass`;
  const expired = partitions
    .map(({ name }) => ({ name, match: /^checks_(\d{4})_(\d{2})$/.exec(name) }))
    .filter(({ match }) => match && Date.UTC(Number(match[1]), Number(match[2]), 1) <= cutoff);
  for (const { name } of expired) await db.unsafe(`DROP TABLE ${name}`);
  return expired.map(({ name }) => name);
}
