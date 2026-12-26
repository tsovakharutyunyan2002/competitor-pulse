import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, PAGE_SIZE } from '../shared/api.ts';
import { SnapshotCard } from './SnapshotCard.tsx';

export function Timeline() {
  const { id = '' } = useParams();
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['snapshots', id],
    queryFn: ({ pageParam }) => api.snapshots(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.length === PAGE_SIZE ? page.at(-1)?.id : undefined),
  });
  const snapshots = data?.pages.flat() ?? [];

  return (
    <>
      <Link to="/" className="back">
        ← All competitors
      </Link>
      <h1>{id}</h1>
      {error && <p className="problem">{error.message}</p>}
      {!data && !error && <p className="empty">Loading…</p>}
      {data && snapshots.length === 0 && <p className="empty">Not checked yet. The first check runs within seconds.</p>}
      <ol className="timeline">
        {snapshots.map((snapshot) => (
          <SnapshotCard key={snapshot.id} snapshot={snapshot} />
        ))}
      </ol>
      {hasNextPage && (
        <button type="button" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>
          Load older checks
        </button>
      )}
    </>
  );
}
