import type { Observation } from '../domain/judge.ts';
import { readListing } from '../domain/listing.ts';
import { errorText } from '../log.ts';

type SourceReply = Observation | { type: 'rate_limited'; retryAfterMs: number };
export type FetchListing = (id: string) => Promise<SourceReply>;

export function httpSource(baseUrl: string, timeoutMs: number): FetchListing {
  const base = baseUrl.replace(/\/+$/, '');
  return async (id) => {
    try {
      // The signal also covers reading the body.
      const response = await fetch(`${base}/listings/${encodeURIComponent(id)}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await response.text();
      if (response.status === 404) return { type: 'missing' };
      if (response.status === 429) {
        return { type: 'rate_limited', retryAfterMs: retryAfterMs(response.headers.get('retry-after')) };
      }
      if (!response.ok) return { type: 'failed', reason: `The source answered HTTP ${response.status}` };
      const listing = readListing(parseJson(body));
      return listing ? { type: 'listing', listing } : { type: 'failed', reason: 'The response was not a listing' };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      return {
        type: 'failed',
        reason: timedOut ? `No answer within ${timeoutMs / 1000}s` : `Connection error: ${errorText(error)}`,
      };
    }
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Retry-After is either a number of seconds or an HTTP date. */
function retryAfterMs(header: string | null): number {
  if (!header) return 1000;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(ms, 0) : 1000;
}
