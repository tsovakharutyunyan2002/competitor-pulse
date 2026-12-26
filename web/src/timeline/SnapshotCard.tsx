import type { ListingField, Outcome, Snapshot, SummaryStatus } from '../../../contract/index.ts';
import { dateTime } from '../shared/format.ts';

const FIELDS: [ListingField, string][] = [
  ['title', 'Title'],
  ['tagline', 'Tagline'],
  ['price', 'Price'],
  ['description', 'Description'],
];

const LABEL: Record<Outcome, string> = {
  baseline: 'First listing',
  unchanged: 'No change',
  changed: 'Changed',
  failed: 'Check failed',
  incomplete: 'Incomplete listing',
  missing: 'Not listed',
};

/** Why a check that is not a change has no summary. */
const NOT_NEEDED: Record<Exclude<Outcome, 'changed'>, string> = {
  baseline: 'No summary: there is nothing to compare with yet.',
  unchanged: 'No summary: nothing changed.',
  failed: 'No summary: the listing could not be fetched.',
  incomplete: 'No summary: an incomplete listing is not compared.',
  missing: 'No summary: the source does not list this competitor at the moment.',
};

/** Why a change has no summary. */
const NO_SUMMARY: Record<Exclude<SummaryStatus, 'ready' | 'not_needed'>, string> = {
  pending: 'The AI summary is being written…',
  retrying: 'No summary yet: the AI service had a problem. It will be tried again.',
  capped: 'No summary yet: the daily AI limit is reached. It continues after midnight UTC.',
  failed: 'No summary: the AI service failed several times.',
};

function whyNoSummary({ outcome, summaryStatus }: Snapshot): string {
  if (outcome !== 'changed') return NOT_NEEDED[outcome];
  return summaryStatus === 'ready' || summaryStatus === 'not_needed' ? '' : NO_SUMMARY[summaryStatus];
}

export function SnapshotCard({ snapshot }: { snapshot: Snapshot }) {
  return (
    <li className={snapshot.outcome}>
      <div className="card-head">
        <span className={`tag ${snapshot.outcome}`}>{LABEL[snapshot.outcome]}</span>
        <time dateTime={snapshot.fetchedAt}>{dateTime(snapshot.fetchedAt)}</time>
      </div>
      {snapshot.summary ? <p className="summary">{snapshot.summary}</p> : <p className="muted">{whyNoSummary(snapshot)}</p>}
      {snapshot.detail && <p className="muted">{snapshot.detail}</p>}
      {snapshot.title !== null && (
        <dl>
          {FIELDS.map(([field, label]) => (
            <div key={field}>
              <dt>{label}</dt>
              <dd>{snapshot[field]}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}
