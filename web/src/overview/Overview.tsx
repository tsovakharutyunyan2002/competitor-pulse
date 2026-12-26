import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo } from 'react';
import { Link } from 'react-router';
import type { Competitor, CompetitorState } from '../../../contract/index.ts';
import { api, REFRESH_MS } from '../shared/api.ts';
import { dateTime } from '../shared/format.ts';
import { AddForm } from './AddForm.tsx';

const STATE_TEXT: Record<CompetitorState, string> = {
  awaiting_first_check: 'Waiting for the first check',
  listed: 'Listed',
  delisted: 'No longer listed',
  never_seen: 'Unknown to the source, check the id',
};

export function Overview() {
  const { data, error } = useQuery({
    queryKey: ['competitors'],
    queryFn: api.competitors,
    // Nothing to refresh while the list is empty. Adding a competitor loads it again.
    refetchInterval: (query) => (query.state.data?.length === 0 ? false : REFRESH_MS),
  });

  const all = data ?? [];

  return (
    <>
      <section className="intro">
        <h1>Competitors</h1>
        <p>Follow a competitor&apos;s listing and read what changed, in plain English.</p>
        <AddForm />
      </section>
      {error && <p className="problem">Could not load the list: {error.message}</p>}
      {!data && !error && <p className="empty">Loading…</p>}
      {data && all.length === 0 && <p className="empty">Nothing is tracked yet. Add an id such as acme-crm.</p>}
      {all.length > 0 && (
        <div className="panel">
          <table>
            <thead>
              <tr>
                <th>Id</th>
                <th>Last 24 hours</th>
                <th>Status</th>
                <th>Last check</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {all.map((competitor) => (
                <Row key={competitor.id} competitor={competitor} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** memo: with thousands of rows, only those that changed are drawn again. */
const Row = memo(function Row({ competitor }: { competitor: Competitor }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.remove(competitor.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['competitors'] }),
  });
  const { id } = competitor;
  return (
    <tr>
      <td>
        <Link className="name" to={`/competitors/${encodeURIComponent(id)}`}>
          <span className="monogram" aria-hidden="true">
            {id.slice(0, 2)}
          </span>
          {id}
        </Link>
      </td>
      <td>{competitor.changedInLast24h ? <span className="tag changed">Changed</span> : <span className="muted">No change</span>}</td>
      <td>
        <span className={`state ${competitor.state}`}>{STATE_TEXT[competitor.state]}</span>
      </td>
      <td className="when">
        {competitor.lastCheckedAt ? dateTime(competitor.lastCheckedAt) : '–'}
      </td>
      <td className="actions">
        <button type="button" className="subtle" aria-label={`Remove ${id}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
          Remove
        </button>
        {remove.error && <span className="problem"> {remove.error.message}</span>}
      </td>
    </tr>
  );
});
