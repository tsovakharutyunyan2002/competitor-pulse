/** The HTTP contract. Types only: imported by both the server and the web app, erased at runtime. */

export type ListingField = 'title' | 'tagline' | 'price' | 'description';

/** What one check of a competitor found. */
export type Outcome =
  | 'baseline' // first complete listing: nothing to compare with
  | 'unchanged'
  | 'changed'
  | 'failed' // timeout, 5xx, unreadable body
  | 'incomplete' // a listing arrived with a field missing, so it was not compared
  | 'missing'; // 404: not listed at the moment

export type SummaryStatus =
  | 'not_needed' // nothing changed in this check
  | 'pending' // queued, no attempt yet
  | 'retrying' // at least one attempt failed; another is scheduled
  | 'capped' // the daily LLM budget is used up
  | 'ready'
  | 'failed'; // gave up after the last attempt

export interface Snapshot {
  id: string;
  fetchedAt: string;
  outcome: Outcome;
  /** Why a check failed or was incomplete. */
  detail: string | null;
  /** The listing fields are null when this check did not return a usable listing. */
  title: string | null;
  tagline: string | null;
  price: string | null;
  description: string | null;
  changed: boolean;
  summary: string | null;
  summaryStatus: SummaryStatus;
}

export type CompetitorState =
  | 'awaiting_first_check'
  | 'listed'
  | 'delisted' // was listed before, is 404 now
  | 'never_seen'; // the source has only ever answered 404

export interface Competitor {
  id: string;
  state: CompetitorState;
  lastCheckedAt: string | null;
  changedInLast24h: boolean;
}
