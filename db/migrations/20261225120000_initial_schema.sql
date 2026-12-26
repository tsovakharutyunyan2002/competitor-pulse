-- migrate:up

CREATE TABLE competitors (
  id                  text PRIMARY KEY,
  removed_at          timestamptz,                         -- soft delete: history survives a re-add
  next_check_at       timestamptz NOT NULL DEFAULT now(),
  last_checked_at     timestamptz,
  last_change_at      timestamptz,
  listed              boolean,                             -- the last definite answer; NULL: none yet
  current_revision_id bigint
);
CREATE INDEX competitors_due ON competitors (next_check_at) WHERE removed_at IS NULL;

-- Each distinct listing content is stored once per competitor.
CREATE TABLE revisions (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  competitor_id text NOT NULL REFERENCES competitors (id),
  fingerprint   text NOT NULL,
  title         text NOT NULL,
  tagline       text NOT NULL,
  price         text NOT NULL,
  description   text NOT NULL,
  UNIQUE (competitor_id, fingerprint)
);
ALTER TABLE competitors
  ADD FOREIGN KEY (current_revision_id) REFERENCES revisions (id);

-- Only transitions that matter. This table is also the summary queue.
CREATE TABLE changes (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  competitor_id    text NOT NULL REFERENCES competitors (id),
  from_revision_id bigint NOT NULL REFERENCES revisions (id),
  to_revision_id   bigint NOT NULL REFERENCES revisions (id),
  detected_at      timestamptz NOT NULL,
  summary          text,
  summary_status   text NOT NULL DEFAULT 'pending' CHECK (summary_status IN ('pending', 'ready', 'failed')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((summary IS NOT NULL) = (summary_status = 'ready'))
);
CREATE INDEX changes_summary_queue ON changes (detected_at DESC) WHERE summary_status = 'pending';
CREATE INDEX changes_reuse ON changes (from_revision_id, to_revision_id) WHERE summary_status = 'ready';

-- One narrow row per poll, whatever happened. Monthly partitions, created and
-- dropped by the worker, so 90-day retention is a DROP TABLE and not a DELETE.
CREATE TABLE checks (
  id            bigserial,
  checked_at    timestamptz NOT NULL,
  competitor_id text NOT NULL REFERENCES competitors (id),
  outcome       text NOT NULL CHECK (outcome IN ('baseline', 'unchanged', 'changed', 'failed', 'incomplete', 'missing')),
  revision_id   bigint REFERENCES revisions (id),
  change_id     bigint REFERENCES changes (id),
  detail        text
) PARTITION BY RANGE (checked_at);
CREATE INDEX checks_timeline ON checks (competitor_id, id DESC);

-- One row per UTC day; the hard cap is enforced by a conditional UPDATE.
CREATE TABLE llm_usage (
  day   date PRIMARY KEY,
  calls integer NOT NULL
);

-- migrate:down
DROP TABLE llm_usage, checks, changes CASCADE;
DROP TABLE competitors, revisions CASCADE;
