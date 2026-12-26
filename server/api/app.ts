import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { errorText, log } from '../log.ts';
import type { Db } from '../store/db.ts';
import { addCompetitor, isTracked, listCompetitors, removeCompetitor, timeline } from '../store/views.ts';

const newCompetitor = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'Use letters, digits, ".", "_" and "-" (at most 100 characters)'),
});
const timelineQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
  before: z.string().regex(/^\d{1,18}$/).optional(),
});

type WithId = { Params: { id: string } };

export function buildApi(db: Db, dailyCap: number): FastifyInstance {
  const app = Fastify({ forceCloseConnections: true });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: 'invalid_request', message: error.issues.map((i) => i.message).join('; ') });
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) log.error('request failed', { error: errorText(error) });
    const message = status >= 500 ? 'Internal error' : (error as Error).message;
    return reply.code(status).send({ error: status >= 500 ? 'internal_error' : 'invalid_request', message });
  });
  const notTracked = (id: string) => ({ error: 'not_tracked', message: `"${id}" is not tracked` });

  app.get('/api/competitors', () => listCompetitors(db));

  // The id is not checked with the source here: that would spend the rate limit outside the
  // worker, and a 404 could also mean "delisted for now". The first check reports it instead.
  app.post('/api/competitors', async (request, reply) => {
    const { id } = newCompetitor.parse(request.body);
    if (!(await addCompetitor(db, id))) {
      return reply.code(409).send({ error: 'already_tracked', message: `"${id}" is already tracked` });
    }
    return reply.code(201).send({ id });
  });

  app.delete<WithId>('/api/competitors/:id', async (request, reply) => {
    const { id } = request.params;
    return (await removeCompetitor(db, id)) ? reply.code(204).send() : reply.code(404).send(notTracked(id));
  });

  app.get<WithId>('/api/competitors/:id/snapshots', async (request, reply) => {
    const { id } = request.params;
    const { limit, before } = timelineQuery.parse(request.query);
    if (!(await isTracked(db, id))) return reply.code(404).send(notTracked(id));
    return timeline(db, id, { limit, before }, dailyCap);
  });

  return app;
}
