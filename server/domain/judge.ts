import type { Outcome } from '../../contract/index.ts';
import { fingerprint, isComplete, missingFields, type Listing, type PartialListing } from './listing.ts';

/** What one request to the source gave us. */
export type Observation =
  | { type: 'listing'; listing: PartialListing }
  | { type: 'missing' }
  | { type: 'failed'; reason: string };

export interface Verdict {
  outcome: Outcome;
  detail: string | null;
  /** The complete listing, when this check returned one. */
  listing: Listing | null;
}

/** The one place that decides what a check means. Compares with the last complete listing we know. */
export function judge(known: Listing | null, seen: Observation): Verdict {
  if (seen.type === 'failed') return { outcome: 'failed', detail: seen.reason, listing: null };
  if (seen.type === 'missing') return { outcome: 'missing', detail: null, listing: null };

  const { listing } = seen;
  if (!isComplete(listing)) {
    const detail = `Missing from the response: ${missingFields(listing).join(', ')}`;
    return { outcome: 'incomplete', detail, listing: null };
  }
  if (known === null) return { outcome: 'baseline', detail: null, listing };
  const same = fingerprint(known) === fingerprint(listing);
  return { outcome: same ? 'unchanged' : 'changed', detail: null, listing };
}
