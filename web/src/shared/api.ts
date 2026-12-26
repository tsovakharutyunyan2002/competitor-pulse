import type { Competitor, Snapshot } from '../../../contract/index.ts';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? `The server answered HTTP ${response.status}`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const path = (id: string) => `/competitors/${encodeURIComponent(id)}`;

export const PAGE_SIZE = 200;
export const REFRESH_MS = 5000;

export const api = {
  competitors: () => call<Competitor[]>('/competitors'),
  add: (id: string) =>
    call<{ id: string }>('/competitors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    }),
  remove: (id: string) => call<void>(path(id), { method: 'DELETE' }),
  snapshots: (id: string, before?: string) => {
    const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (before) query.set('before', before);
    return call<Snapshot[]>(`${path(id)}/snapshots?${query}`);
  },
};
