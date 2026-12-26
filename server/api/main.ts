import { log } from '../log.ts';
import { loadSettings } from '../settings.ts';
import { connect } from '../store/db.ts';
import { buildApi } from './app.ts';

const settings = loadSettings();
const db = connect(settings.DATABASE_URL);
const app = buildApi(db, settings.LLM_DAILY_CAP);
await app.listen({ port: settings.API_PORT, host: '0.0.0.0' });
log.info('api listening', { port: settings.API_PORT });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await app.close();
    await db.end({ timeout: 2 });
    process.exit(0);
  });
}
