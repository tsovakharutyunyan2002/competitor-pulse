import { z } from 'zod';
import { SYSTEM_PROMPT, usableSummary, userPrompt } from '../domain/summary.ts';
import type { Listing } from '../domain/listing.ts';
import type { Settings } from '../settings.ts';

export type Summarize = (before: Listing, after: Listing) => Promise<string>;

const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.unknown() }), finish_reason: z.unknown() })).min(1),
});

type LlmSettings = Pick<Settings, 'LLM_BASE_URL' | 'LLM_API_KEY' | 'LLM_MODEL' | 'LLM_TIMEOUT_MS'>;

/** Any endpoint with the OpenAI Chat Completions shape. One call here is exactly one billed request: no hidden retries. */
export function chatCompletions(settings: LlmSettings): Summarize {
  return async (before, after) => {
    const response = await fetch(`${settings.LLM_BASE_URL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${settings.LLM_API_KEY}` },
      signal: AbortSignal.timeout(settings.LLM_TIMEOUT_MS),
      body: JSON.stringify({
        model: settings.LLM_MODEL,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt(before, after) },
        ],
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`LLM answered HTTP ${response.status}`);
    }
    const parsed = completion.safeParse(await response.json().catch(() => null));
    const choice = parsed.data?.choices[0];
    const summary = usableSummary(choice?.message.content, choice?.finish_reason);
    if (!summary) throw new Error('LLM answer was empty, cut off, too long or a refusal');
    return summary;
  };
}
