# CompetitorPulse

Tracks competitor listings from an unreliable third-party source and explains, in plain English, the changes that matter to a product manager.

TypeScript on Node.js 24 · Fastify · PostgreSQL · dbmate migrations · React

## Run it

```bash
docker compose up --build
```

Open http://localhost:8088 and track `acme-crm`, `north-analytics`, `ferry-pay`, `lumen-docs` or `orbit-hr`. The source publishes a new version every 2 minutes; to see one now:

```bash
curl -X POST localhost:4002/control/advance -d '{}'
```

Ports: 8088 (web), 3100 (API), 4001 (mock LLM) and 4002 (source).

### Use another source or LLM

By default the **provided mock LLM** is used. Any endpoint with the OpenAI Chat Completions shape works. Put what you want to change in `.env.docker` (git-ignored) and run `docker compose --env-file .env.docker up --build`:

| Variable | Default |
|---|---|
| `COMPOSE_SOURCE_BASE_URL` | `http://listing-source:4002` |
| `COMPOSE_SOURCE_MAX_RPS` | `4.8` |
| `COMPOSE_POLL_INTERVAL_SECONDS` | `20` (production: `900`) |
| `COMPOSE_LLM_BASE_URL` | `http://mock-llm:4001/v1` (OpenAI: `https://api.openai.com/v1`) |
| `COMPOSE_LLM_API_KEY`, `COMPOSE_LLM_MODEL` | `mock-key`, `mock-llm` |
| `COMPOSE_LLM_DAILY_CAP` | `2000` |

From a container, a service on your own machine is `http://host.docker.internal:<port>`.

### Without Docker

Needs Node.js 24, Python 3 and PostgreSQL 15 or later.

```bash
npm install && cp .env.example .env
createdb competitor_pulse_v2 && npm run migrate
npm run sim:source   # each of these in its own terminal
npm run sim:llm
npm run worker
npm run api
npm run web          # http://localhost:5180
```

### Tests

```bash
createdb competitor_pulse_v2_test
npm test
npm run typecheck
```

`domain.test.ts` covers the pure rules: prices, clean-up and what counts as a change. `system.test.ts` runs the real API, poller and summarizer against PostgreSQL and small local HTTP servers. It empties its database, so it only accepts one with `_test` in the name (see `.env.test`).

## How it is built

```
contract/    HTTP types shared by server and web
server/
  domain/    pure rules: what a listing, a price and a change is
  store/     SQL, one file per concern
  worker/    process 1: polls the source and writes summaries
  api/       process 2: REST
  test/
db/          migrations
web/         React
simulators/  provided with the assignment, unchanged
```

```
source ──> pacer ──> judge ──> one transaction: check + revision + queued change ──> summarizer ──> LLM
(HTTP)   (4.8 rps)  (pure)                        PostgreSQL                        (daily budget)
                                                      │
                                          browser <── API
```

The two processes share only the database. Run exactly one worker, because the rate limit is kept in its memory. The API can run in any number of copies.

## The production numbers

**6,000 competitors every 15 minutes is 6.7 requests/s. The source allows 5.** It does not fit, even before retries. The worker always checks the most overdue competitor next, at 4.8 requests/s. So nothing is skipped and all slow down equally, to one check about every 22 minutes. To truly get 15 minutes, ask the source for about 7.5 requests/s or a bulk endpoint, or track at most about 4,000 competitors.

**2,000 LLM calls a day is one per competitor every three days.** Calls are only made for changes that matter, and a transition that was summarized before reuses that summary. When the cap is reached, the snapshot is still stored and shown, and the UI says why the summary is missing. Waiting summaries continue after midnight UTC, newest first.

**90 days of every poll is about 37 million rows.** Each poll is one narrow row in `checks`. Listing texts are stored once per distinct content in `revisions`. `checks` is partitioned by month, so retention drops a table instead of deleting rows.

## Main decisions

| Question | Decision | Considered instead |
|---|---|---|
| What is a change? | A difference in title, tagline, price or description after cleaning up entities, whitespace, letter case, quotes and price format. `USD 39 per month` equals `$39.00/mo`. | Asking the LLM: it would spend the budget on noise. |
| Incomplete listing | Recorded with the missing field, not compared, and tried again within a minute. | Comparing it: a random gap would look like a change. |
| Competitor disappears (404) | Recorded as "not listed", without a summary. When it comes back, it is compared with its last known listing. | Forgetting it: a price change during the gap would be lost. |
| Adding an unknown id | Accepted, then shown as "unknown to the source". A 404 can also mean "delisted for now", and a check in the API would use the rate limit outside the worker. | Rejecting it with 404. |
| Rate limit | One worker with evenly spaced requests. A 429 pauses everything for `Retry-After` and is not recorded as a failed check. | A shared limiter in Redis: only needed for several workers. |
| LLM problems | The poll is committed first; the summary is a queued job with a timeout and 5 attempts. | Calling the LLM while polling. |
| LLM cap | A conditional `UPDATE` per UTC day. Every attempt counts, including failed ones. | An in-memory counter: a restart would reset it. |
| Unusable LLM answer | Empty, cut-off, too long or refusing answers are rejected and tried again. | Showing them. |

`summaryStatus` tells the UI why there is no summary: `not_needed`, `pending`, `retrying`, `capped` or `failed`.

## API

The contract from the brief, plus:

- `GET /api/competitors` also returns `state`, `lastCheckedAt` and `changedInLast24h`.
- `GET /api/competitors/:id/snapshots?limit=200&before=<snapshot id>` pages through the history. The listing fields are `null` for polls that returned no usable listing.
- Snapshots add `id`, `outcome`, `detail` and `summaryStatus`.

## Left out on purpose

- Live push to the browser: it asks again every 5 seconds.
- Search and filters, and automated tests for the web app.
- Authentication (single internal user), metrics and alerts, and a cloud deployment.
- Judging how important a text change is: a typo fix counts as a change.
- Several workers: at 5 requests/s, one is mostly idle.
- Accepting that a field is gone for good: a listing that always lacks a field stays "incomplete".

## AI tools

Built with Claude Code. Its first version had live push updates, filters and standby workers. I had these removed because the brief doesn't need them.
