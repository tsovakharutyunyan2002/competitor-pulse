import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  API_PORT: z.coerce.number().int().default(3100),
  SOURCE_BASE_URL: z.url(),
  SOURCE_MAX_RPS: z.coerce.number().positive().default(4.8),
  SOURCE_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  POLL_INTERVAL_SECONDS: z.coerce.number().positive().default(900),
  HISTORY_DAYS: z.coerce.number().int().min(1).default(90),
  LLM_BASE_URL: z.url(),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  LLM_DAILY_CAP: z.coerce.number().int().min(0).default(2000),
});

export type Settings = z.infer<typeof schema>;

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid settings:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
