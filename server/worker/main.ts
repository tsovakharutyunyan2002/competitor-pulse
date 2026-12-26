import { errorText, log } from '../log.ts';
import { loadSettings } from '../settings.ts';
import { connect } from '../store/db.ts';
import { maintainPartitions } from '../store/history.ts';
import { chatCompletions } from './llm.ts';
import { Pacer } from './pacer.ts';
import { runPoller } from './poller.ts';
import { httpSource } from './source.ts';
import { runSummarizer } from './summarizer.ts';

// Run exactly one worker: the rate limit for the source is kept in its memory.
const settings = loadSettings();
const db = connect(settings.DATABASE_URL);
const stop = new AbortController();
for (const name of ['SIGINT', 'SIGTERM'] as const) process.on(name, () => stop.abort());

const housekeeping = async () => {
  const dropped = await maintainPartitions(db, settings.HISTORY_DAYS);
  if (dropped.length) log.info('dropped expired history', { dropped });
};
await housekeeping();
setInterval(() => housekeeping().catch((error) => log.error('housekeeping', { error: errorText(error) })), 3_600_000).unref();

log.info('worker started', { source: settings.SOURCE_BASE_URL, model: settings.LLM_MODEL });
await Promise.all([
  runPoller(
    db,
    httpSource(settings.SOURCE_BASE_URL, settings.SOURCE_TIMEOUT_MS),
    new Pacer(settings.SOURCE_MAX_RPS),
    settings.POLL_INTERVAL_SECONDS,
    stop.signal,
  ),
  runSummarizer(db, chatCompletions(settings), settings.LLM_DAILY_CAP, stop.signal),
]);
await db.end();
log.info('worker stopped');
