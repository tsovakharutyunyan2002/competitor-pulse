import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test, type TestContext } from 'node:test';
import type { Competitor, Snapshot } from '../../contract/index.ts';
import { buildApi } from '../api/app.ts';
import type { Listing } from '../domain/listing.ts';
import { MAX_ATTEMPTS } from '../domain/summary.ts';
import { loadSettings } from '../settings.ts';
import { connect } from '../store/db.ts';
import { dueCompetitors, maintainPartitions, recordCheck } from '../store/history.ts';
import { callsToday, takeCall } from '../store/summaries.ts';
import { chatCompletions, type Summarize } from '../worker/llm.ts';
import { Pacer } from '../worker/pacer.ts';
import { runPoller } from '../worker/poller.ts';
import { httpSource } from '../worker/source.ts';
import { runSummarizer } from '../worker/summarizer.ts';

const settings = loadSettings();
if (!settings.DATABASE_URL.includes('_test')) throw new Error('These tests empty the database: use one with _test in its name');

const CAP = 10;
const INTERVAL = 900;
const db = connect(settings.DATABASE_URL);
const api = buildApi(db, CAP);
const acme: Listing = { title: 'Acme CRM', tagline: 'Simple CRM', price: '$39/mo', description: 'Leads & deals' };

before(() => maintainPartitions(db, 90));
beforeEach(() => db`TRUNCATE checks, changes, revisions, competitors, llm_usage CASCADE`);
after(() => db.end());

const add = (id = 'acme') => api.inject({ method: 'POST', url: '/api/competitors', payload: { id } });
const remove = (id = 'acme') => api.inject({ method: 'DELETE', url: `/api/competitors/${id}` });
const list = async () => (await api.inject('/api/competitors')).json<Competitor[]>();
const timeline = async (query = '') => (await api.inject(`/api/competitors/acme/snapshots${query}`)).json<Snapshot[]>();
const see = (listing: Partial<Record<keyof Listing, string | null>> = {}) =>
  recordCheck(db, 'acme', { type: 'listing', listing: { ...acme, ...listing } }, INTERVAL);
const seeMissing = () => recordCheck(db, 'acme', { type: 'missing' }, INTERVAL);
const seeFailure = () => recordCheck(db, 'acme', { type: 'failed', reason: 'The source answered HTTP 503' }, INTERVAL);

async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Runs the real summarizer until the condition holds. */
async function summarizeUntil(llm: Summarize, condition: () => Promise<boolean>, what: string): Promise<void> {
  const stop = new AbortController();
  const running = runSummarizer(db, llm, CAP, stop.signal);
  try {
    await until(condition, what);
  } finally {
    stop.abort();
    await running;
  }
}
const noneWaiting = async () => (await db`SELECT 1 FROM changes WHERE summary_status = 'pending'`).length === 0;

function serve(t: TestContext, handler: RequestListener): string {
  const server = createServer(handler).listen(0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

describe('API', () => {
  test('add, list and remove', async () => {
    const added = await add();
    assert.equal(added.statusCode, 201);
    assert.deepEqual(added.json(), { id: 'acme' });
    assert.equal((await add()).statusCode, 409);
    assert.deepEqual(await list(), [
      { id: 'acme', state: 'awaiting_first_check', lastCheckedAt: null, changedInLast24h: false },
    ]);
    assert.equal((await remove()).statusCode, 204);
    assert.equal((await remove()).statusCode, 404);
    assert.deepEqual(await list(), []);
  });

  test('bad input is a 400', async () => {
    for (const payload of [{}, { id: '' }, { id: 'a b' }, { id: '../etc' }, { id: 7 }]) {
      const response = await api.inject({ method: 'POST', url: '/api/competitors', payload });
      assert.equal(response.statusCode, 400, JSON.stringify(payload));
    }
    await add();
    assert.equal((await api.inject('/api/competitors/acme/snapshots?limit=0')).statusCode, 400);
  });

  test('a removed competitor has no timeline, and gets its history back when it is added again', async () => {
    await add();
    await see();
    await remove();
    assert.equal((await api.inject('/api/competitors/acme/snapshots')).statusCode, 404);
    assert.equal(await see(), null, 'a check that ends after the removal is dropped');
    await add();
    assert.equal((await timeline()).length, 1);
  });

  test('state follows the source', async () => {
    const state = async () => (await list())[0]!.state;
    await add();
    await seeMissing();
    assert.equal(await state(), 'never_seen');
    await see();
    assert.equal(await state(), 'listed');
    await seeFailure();
    assert.equal(await state(), 'listed', 'a failure says nothing about being listed');
    await seeMissing();
    assert.equal(await state(), 'delisted');
  });

  test('the 24-hour mark', async () => {
    const changed = async () => (await list())[0]!.changedInLast24h;
    await add();
    await see();
    assert.equal(await changed(), false);
    await see({ price: '$29/mo' });
    assert.equal(await changed(), true);
    await db`UPDATE competitors SET last_change_at = now() - interval '25 hours'`;
    assert.equal(await changed(), false);
  });

  test('older snapshots can be paged', async () => {
    await add();
    for (const price of ['$1/mo', '$2/mo', '$3/mo', '$4/mo']) await see({ price });
    const first = await timeline('?limit=2');
    const second = await timeline(`?limit=2&before=${first[1]!.id}`);
    assert.deepEqual([...first, ...second].map((s) => s.price), ['$4/mo', '$3/mo', '$2/mo', '$1/mo']);
  });
});

describe('history', () => {
  beforeEach(async () => {
    await add();
    await see();
  });

  test('every check is kept, and equal content is stored once', async () => {
    await see();
    await seeFailure();
    await see({ price: null });
    await see({ price: '$29/mo' });
    const snapshots = await timeline();
    assert.deepEqual(snapshots.map((s) => s.outcome), ['changed', 'incomplete', 'failed', 'unchanged', 'baseline']);
    assert.deepEqual(snapshots.map((s) => s.changed), [true, false, false, false, false]);
    assert.equal(snapshots[2]!.detail, 'The source answered HTTP 503');
    assert.equal(snapshots[2]!.title, null);
    assert.equal((await db`SELECT 1 FROM revisions`).length, 2);
  });

  test('after being delisted, it is compared with its last known listing', async () => {
    await seeMissing();
    assert.equal(await see(), 'unchanged');
    await seeMissing();
    assert.equal(await see({ price: '$49/mo' }), 'changed');
  });

  test('failed and incomplete checks are repeated sooner', async () => {
    const wait = async () => {
      const [row] = await db<{ wait: number }[]>`
        SELECT extract(epoch FROM next_check_at - last_checked_at)::int AS wait FROM competitors`;
      return row!.wait;
    };
    assert.equal(await wait(), INTERVAL);
    await seeFailure();
    assert.equal(await wait(), 60);
    await see({ title: null });
    assert.equal(await wait(), 60);
  });

  test('retention drops only months that are fully past it', async () => {
    await db.unsafe(`CREATE TABLE checks_2020_01 PARTITION OF checks FOR VALUES FROM ('2020-01-01Z') TO ('2020-02-01Z')`);
    assert.deepEqual(await maintainPartitions(db, 90), ['checks_2020_01']);
    assert.deepEqual(await maintainPartitions(db, 90), []);
  });
});

describe('summaries', () => {
  beforeEach(async () => {
    await add();
    await see();
  });

  test('the change is visible at once, the summary follows', async () => {
    await see({ price: '$29/mo' });
    assert.equal((await timeline())[0]!.summaryStatus, 'pending');
    await summarizeUntil(async (before, after) => `Price went from ${before.price} to ${after.price}.`, noneWaiting, 'done');
    const [latest, first] = await timeline();
    assert.equal(latest!.summaryStatus, 'ready');
    assert.equal(latest!.summary, 'Price went from $39/mo to $29/mo.');
    assert.equal(first!.summaryStatus, 'not_needed');
  });

  test('checks that are not a change never call the LLM', async () => {
    await see();
    await seeFailure();
    await seeMissing();
    await see({ price: null });
    assert.equal((await db`SELECT 1 FROM changes`).length, 0);
  });

  test('a failing LLM is tried again, then given up, and the snapshot stays', async () => {
    await see({ price: '$29/mo' });
    const attempts = async () => (await db<{ attempts: number }[]>`SELECT attempts FROM changes`)[0]!.attempts;
    const broken: Summarize = async () => {
      throw new Error('LLM answered HTTP 500');
    };
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await db`UPDATE changes SET next_attempt_at = now()`;
      await summarizeUntil(broken, async () => (await attempts()) === attempt, `attempt ${attempt} is stored`);
      assert.equal((await timeline())[0]!.summaryStatus, attempt < MAX_ATTEMPTS ? 'retrying' : 'failed');
    }
    assert.equal((await timeline())[0]!.price, '$29/mo');
    assert.equal(await callsToday(db), MAX_ATTEMPTS, 'failed attempts count towards the cap');
  });

  test('the same change is paid for once', async () => {
    let calls = 0;
    const llm: Summarize = async () => `Summary number ${(calls += 1)}`;
    await see({ tagline: 'B' });
    await summarizeUntil(llm, noneWaiting, 'the first change is done');
    await see();
    await see({ tagline: 'B' });
    await summarizeUntil(llm, noneWaiting, 'the others are done');
    assert.equal(calls, 2, 'A to B and B to A');
    const [again, , original] = await timeline();
    assert.equal(again!.summary, original!.summary);
  });

  test('a summary that can be reused does not wait for budget', async () => {
    await see({ tagline: 'B' });
    await summarizeUntil(async () => 'The tagline is now B.', noneWaiting, 'the first change is done');
    await see();
    await see({ tagline: 'B' }); // reusable
    await see({ tagline: 'C' }); // needs a call
    await db`UPDATE llm_usage SET calls = ${CAP}`;
    const statuses = async () => (await timeline()).slice(0, 2).map((s) => s.summaryStatus);
    const overCap: Summarize = async () => assert.fail('over the cap');
    await summarizeUntil(overCap, async () => (await statuses())[1] === 'ready', 'the free one is done');
    assert.deepEqual(await statuses(), ['capped', 'ready']);
  });

  test('many changes at once: each is summarized exactly once, at most three at a time', async () => {
    for (let i = 1; i <= 8; i += 1) await see({ tagline: `Tagline ${i}` });
    const asked: string[] = [];
    const waiting: (() => void)[] = [];
    let most = 0;
    const llm: Summarize = async (_, after) => {
      asked.push(after.tagline);
      // Nobody gets an answer until three calls wait together (the last two of the eight do not have to).
      const answered = new Promise<void>((resolve) => waiting.push(resolve));
      most = Math.max(most, waiting.length);
      if (waiting.length === 3 || asked.length === 8) waiting.splice(0).forEach((answer) => answer());
      await answered;
      return `Summary for ${after.tagline}`;
    };
    await summarizeUntil(llm, noneWaiting, 'all are done');
    assert.equal(asked.length, 8);
    assert.equal(new Set(asked).size, 8);
    assert.equal(most, 3);
    assert.equal(await callsToday(db), 8);
  });

  test('the daily cap is hard, also with parallel callers', async () => {
    const granted = await Promise.all(Array.from({ length: 30 }, () => takeCall(db, CAP)));
    assert.equal(granted.filter(Boolean).length, CAP);
    assert.equal(await takeCall(db, 0), false);
  });

  test('at the cap the user is told, and it continues the next day', async () => {
    await see({ price: '$29/mo' });
    await db`INSERT INTO llm_usage VALUES ((now() AT TIME ZONE 'utc')::date, ${CAP})`;
    let calls = 0;
    const llm: Summarize = async () => `Summary number ${(calls += 1)}`;
    const enoughTime = Date.now() + 300;
    await summarizeUntil(llm, async () => Date.now() > enoughTime, 'the summarizer had time to try');
    assert.equal(calls, 0);
    assert.equal((await timeline())[0]!.summaryStatus, 'capped');

    await db`UPDATE llm_usage SET day = day - 1`;
    await summarizeUntil(llm, noneWaiting, 'done');
    assert.equal((await timeline())[0]!.summaryStatus, 'ready');
  });
});

describe('LLM client', () => {
  const ask = (url: string, timeout = 1000) =>
    chatCompletions({ LLM_BASE_URL: `${url}/v1`, LLM_API_KEY: 'key', LLM_MODEL: 'model', LLM_TIMEOUT_MS: timeout })(
      acme, { ...acme, price: '$29/mo' });
  const answer = (content: string) => JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] });

  test('sends the change and returns the summary', async (t) => {
    let sent = '';
    const url = serve(t, async (request, response) => {
      for await (const chunk of request) sent += chunk;
      assert.equal(request.url, '/v1/chat/completions');
      response.end(answer('Price dropped to $29/mo.'));
    });
    assert.equal(await ask(url), 'Price dropped to $29/mo.');
    assert.match(JSON.parse(sent).messages[1].content, /"\$39\/mo" -> "\$29\/mo"/);
  });

  test('errors, unusable answers and silence are all failures', async (t) => {
    await assert.rejects(ask(serve(t, (_, response) => response.writeHead(500).end())), /HTTP 500/);
    await assert.rejects(ask(serve(t, (_, response) => response.end(answer('')))), /empty/);
    await assert.rejects(ask(serve(t, (_, response) => response.end('<html>'))), /empty/);
    await assert.rejects(ask(serve(t, () => {}), 100), { name: 'TimeoutError' });
  });
});

describe('source and poller', () => {
  test('what each answer of the source means', async (t) => {
    const reply = (handler: RequestListener) => httpSource(serve(t, handler), 100)('acme');
    assert.deepEqual(await reply((_, r) => r.end(JSON.stringify(acme))), { type: 'listing', listing: acme });
    assert.deepEqual(await reply((_, r) => r.writeHead(404).end('{}')), { type: 'missing' });
    assert.deepEqual(await reply((_, r) => r.writeHead(429, { 'retry-after': '3' }).end()), { type: 'rate_limited', retryAfterMs: 3000 });
    assert.deepEqual(await reply((_, r) => r.writeHead(502).end('<h1>')), { type: 'failed', reason: 'The source answered HTTP 502' });
    assert.deepEqual(await reply((_, r) => r.end('<html>')), { type: 'failed', reason: 'The response was not a listing' });
    assert.deepEqual(await reply(() => {}), { type: 'failed', reason: 'No answer within 0.1s' });
  });

  test('new competitors go first, then the most overdue', async () => {
    for (const id of ['late', 'later', 'new', 'not-due']) await add(id);
    await db`UPDATE competitors SET last_checked_at = now(), next_check_at = now() - interval '1 minute' WHERE id = 'late'`;
    await db`UPDATE competitors SET last_checked_at = now(), next_check_at = now() - interval '1 hour' WHERE id = 'later'`;
    await db`UPDATE competitors SET last_checked_at = now(), next_check_at = now() + interval '1 hour' WHERE id = 'not-due'`;
    assert.deepEqual(await dueCompetitors(db, [], 10), ['new', 'later', 'late']);
    assert.deepEqual(await dueCompetitors(db, ['new'], 1), ['later']);
  });

  test('requests are spaced, and a 429 stops all of them without becoming a failed check', async (t) => {
    const hits: number[] = [];
    const url = serve(t, (_, response) => {
      hits.push(Date.now());
      if (hits.length === 2) response.writeHead(429, { 'retry-after': '1' }).end();
      else response.end(JSON.stringify(acme));
    });
    for (const id of ['a', 'b', 'c', 'd']) await add(id);
    const stop = new AbortController();
    const running = runPoller(db, httpSource(url, 1000), new Pacer(10), INTERVAL, stop.signal);
    try {
      await until(async () => (await db`SELECT 1 FROM checks`).length === 4, 'all four are checked');
    } finally {
      stop.abort();
      await running;
    }
    const outcomes = await db<{ outcome: string }[]>`SELECT outcome FROM checks`;
    assert.deepEqual(outcomes.map((row) => row.outcome), Array(4).fill('baseline'));
    assert.equal(hits.length, 5, 'only the rate-limited request is repeated');
    const gaps = hits.slice(1).map((hit, i) => hit - hits[i]!);
    assert.ok(gaps.every((gap) => gap >= 80), `spaced by about 100 ms, but was ${gaps}`);
    assert.ok(gaps[1]! >= 950, `waited for Retry-After, but was ${gaps[1]} ms`);
  });
});
