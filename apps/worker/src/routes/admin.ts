import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAdmin } from '../lib/auth';
import { badRequest } from '../lib/http';
import { supabase } from '../lib/supabase';
import { readJson, validate, type Schema } from '../lib/validate';
import { deleteSessionData, lookupData } from '../services/admin-data';
import {
  dailyCounts,
  eventsFunnel,
  eventsSummary,
  listPaginated,
  mobileSummary,
  resultsByTest,
  type EventFilter,
  type ListQuery,
} from '../services/admin-stats';
import { listUsers, userDetail, type AdminUsersQuery } from '../services/admin-users';
import { listContactMessages, setContactHandled, type ContactListQuery } from '../services/contact';
import { EVENT_NAMES, PLATFORMS } from '../services/events';
import { updateTest } from '../services/tests';

// Faz 5: admin paneli (Nest'teki AdminController, AdminTestsController ve
// AdminContactController). Bütün uçlar ADMIN_EMAILS listesindeki bir hesap
// ister. Nest'teki gibi oturum kontrolü doğrulamadan önce çalışır; olmayan bir
// yol 401 değil 404 dönsün diye kontrol alt uygulamaya değil uçlara takılı.

// Nest'teki ParseUUIDPipe.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseUuid(value: string): string {
  if (!UUID.test(value)) throw badRequest('Validation failed (uuid is expected)');
  return value;
}

const RANGE: Schema = {
  from: { type: 'iso8601', optional: true },
  to: { type: 'iso8601', optional: true },
};
const EVENTS_QUERY: Schema = { ...RANGE, platform: { in: PLATFORMS, optional: true } };
const PAGE = { type: 'int', optional: true, toNumber: true, min: 1, default: 1 } as const;
const pageSize = (fallback: number) =>
  ({ type: 'int', optional: true, toNumber: true, min: 1, max: 100, default: fallback }) as const;
const LIST_QUERY: Schema = {
  page: PAGE,
  pageSize: pageSize(20),
  testId: { type: 'string', optional: true },
  ...RANGE,
};

export const adminRoutes = new Hono<AppEnv>()
  .get('/events/summary', requireAdmin, async (c) =>
    c.json(await eventsSummary(supabase(c.env), validate<EventFilter>(EVENTS_QUERY, c.req.query()))),
  )
  .get('/events/trend', requireAdmin, async (c) => {
    const query = validate<EventFilter & { name: string }>(
      { ...EVENTS_QUERY, name: { type: 'string', in: EVENT_NAMES } },
      c.req.query(),
    );
    return c.json(await dailyCounts(supabase(c.env), 'events', query));
  })
  .get('/events/funnel', requireAdmin, async (c) =>
    c.json(await eventsFunnel(supabase(c.env), validate<EventFilter>(EVENTS_QUERY, c.req.query()))),
  )
  .get('/events/daily-total', requireAdmin, async (c) =>
    c.json(await dailyCounts(supabase(c.env), 'events', validate<EventFilter>(EVENTS_QUERY, c.req.query()))),
  )
  .get('/results', requireAdmin, async (c) =>
    c.json(await listPaginated(supabase(c.env), 'results', validate<ListQuery>(LIST_QUERY, c.req.query()))),
  )
  .get('/results/by-test', requireAdmin, async (c) => c.json(await resultsByTest(supabase(c.env))))
  .get('/results/daily-total', requireAdmin, async (c) => {
    const { from, to } = validate<EventFilter>(EVENTS_QUERY, c.req.query());
    return c.json(await dailyCounts(supabase(c.env), 'results', { from, to }));
  })
  .get('/comparisons', requireAdmin, async (c) =>
    c.json(await listPaginated(supabase(c.env), 'comparisons', validate<ListQuery>(LIST_QUERY, c.req.query()))),
  )
  .get('/comparisons/daily-total', requireAdmin, async (c) => {
    const { from, to } = validate<EventFilter>(EVENTS_QUERY, c.req.query());
    return c.json(await dailyCounts(supabase(c.env), 'comparisons', { from, to }));
  })
  .get('/mobile', requireAdmin, async (c) => {
    const { from, to } = validate<EventFilter>(EVENTS_QUERY, c.req.query());
    return c.json(await mobileSummary(supabase(c.env), from, to));
  })
  .get('/users', requireAdmin, async (c) => {
    const query = validate<AdminUsersQuery>(
      {
        page: PAGE,
        pageSize: pageSize(25),
        q: { type: 'string', optional: true, maxLength: 100 },
        type: { in: ['all', 'registered', 'guest'], optional: true },
        sort: { in: ['newest', 'oldest'], optional: true },
      },
      c.req.query(),
    );
    return c.json(await listUsers(supabase(c.env), query));
  })
  .get('/users/:id', requireAdmin, async (c) =>
    c.json(await userDetail(supabase(c.env), parseUuid(c.req.param('id')))),
  )
  .get('/data/lookup', requireAdmin, async (c) => {
    const { q } = validate<{ q: string }>({ q: { type: 'string', notEmpty: true, maxLength: 500 } }, c.req.query());
    return c.json(await lookupData(supabase(c.env), q));
  })
  .delete('/data/sessions/:sessionId', requireAdmin, async (c) =>
    c.json(await deleteSessionData(supabase(c.env), c.req.param('sessionId'))),
  )
  // Okuma için herkese açık GET /tests yeterli; burada yalnızca yazma var.
  .put('/tests/:testId', requireAdmin, async (c) => {
    const dto = validate<{ definition: Record<string, unknown> }>(
      { definition: { type: 'object' } },
      await readJson(c.req.raw),
    );
    return c.json(await updateTest(supabase(c.env), c.req.param('testId'), dto.definition));
  })
  .get('/contact', requireAdmin, async (c) => {
    const query = validate<ContactListQuery>(
      { page: PAGE, pageSize: pageSize(20), status: { in: ['open', 'handled', 'all'], optional: true } },
      c.req.query(),
    );
    return c.json(await listContactMessages(supabase(c.env), query));
  })
  .patch('/contact/:id', requireAdmin, async (c) => {
    const id = parseUuid(c.req.param('id'));
    const dto = validate<{ handled: boolean }>({ handled: { type: 'boolean' } }, await readJson(c.req.raw));
    return c.json(await setContactHandled(supabase(c.env), id, dto.handled));
  });
