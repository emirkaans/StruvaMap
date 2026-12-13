import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { limit } from '../lib/rate-limit';
import { supabase } from '../lib/supabase';
import { readJson, validate } from '../lib/validate';
import { acceptInvite, createInvite, endPair, findMyPairs } from '../services/pairs';
import { getHistory, getToday, submitAnswer } from '../services/pulse';
import {
  addNote,
  assignResult,
  createRelationship,
  deleteNote,
  linkPulse,
  listRelationships,
  relationshipDetail,
  relationshipMap,
  removeRelationship,
  renameRelationship,
  setArchived,
  type AssignResult,
  type CreateRelationship,
} from '../services/relationships';

// Faz 3: nabız eşleşmeleri, günlük check-in ve ilişki haritası (Nest'teki
// pairs, pulse ve relationships modülleri). Hepsi yalnızca oturumlu mobil
// kullanıcı için; Nest'teki gibi önce istek sınırı, sonra oturum kontrolü.
// Oturum kontrolü alt uygulamaya değil tek tek uçlara takılı: olmayan bir yol
// Nest'teki gibi 401 değil 404 dönsün.

const required = { type: 'string', notEmpty: true } as const;
const LABEL = { type: 'string', notEmpty: true, maxLength: 40 } as const;

// --- /pairs ---
export const pairsRoutes = new Hono<AppEnv>()
  .post('/invite', limit(10), requireUser, async (c) => {
    const dto = validate<{ testId: string }>({ testId: required }, await readJson(c.req.raw));
    return c.json(await createInvite(supabase(c.env), c.var.user.id, dto.testId), 201);
  })
  .post('/accept', limit(10), requireUser, async (c) => {
    const dto = validate<{ inviteCode: string }>({ inviteCode: required }, await readJson(c.req.raw));
    return c.json(await acceptInvite(supabase(c.env), c.var.user.id, dto.inviteCode), 201);
  })
  // Davet eden, karşı taraf kabul edene kadar bunu yoklar.
  .get('/mine', requireUser, async (c) => c.json(await findMyPairs(supabase(c.env), c.var.user.id)))
  .delete('/:id', requireUser, async (c) => {
    await endPair(supabase(c.env), c.var.user.id, c.req.param('id'));
    return c.body(null, 200);
  });

// --- /pulse ---
export const pulseRoutes = new Hono<AppEnv>()
  .get('/today', requireUser, async (c) =>
    c.json(await getToday(supabase(c.env), c.var.user.id, c.req.query('pairId') as string)),
  )
  .get('/history', requireUser, async (c) => {
    const query = validate<{ pairId: string; days?: number }>(
      { pairId: required, days: { type: 'int', optional: true, toNumber: true, min: 7, max: 90 } },
      c.req.query(),
    );
    return c.json(await getHistory(supabase(c.env), c.var.user.id, query.pairId, query.days));
  })
  .post('/answer', requireUser, async (c) => {
    const dto = validate<{ checkinId: string; answer: number }>(
      { checkinId: required, answer: { type: 'int', min: 1, max: 5 } },
      await readJson(c.req.raw),
    );
    const { today, notify } = await submitAnswer(c.env, supabase(c.env), c.var.user.id, dto.checkinId, dto.answer);
    c.executionCtx.waitUntil(notify());
    return c.json(today, 201);
  });

// --- /relationships ---
// Sabit yollar (map, assign) ':id'den önce tanımlı.
export const relationshipsRoutes = new Hono<AppEnv>()
  .get('/', requireUser, async (c) => c.json(await listRelationships(supabase(c.env), c.var.user.id)))
  .get('/map', requireUser, async (c) => c.json(await relationshipMap(supabase(c.env), c.var.user.id)))
  .post('/assign', requireUser, async (c) => {
    const dto = validate<AssignResult>(
      { resultId: required, relationshipId: { type: 'string', optional: true } },
      await readJson(c.req.raw),
    );
    return c.json(await assignResult(supabase(c.env), c.var.user.id, dto), 201);
  })
  .post('/', requireUser, async (c) => {
    const dto = validate<CreateRelationship>({ testId: required, label: LABEL }, await readJson(c.req.raw));
    return c.json(await createRelationship(supabase(c.env), c.var.user.id, dto), 201);
  })
  .get('/:id', requireUser, async (c) => c.json(await relationshipDetail(supabase(c.env), c.var.user.id, c.req.param('id'))))
  .patch('/:id', requireUser, async (c) => {
    const dto = validate<{ label: string }>({ label: LABEL }, await readJson(c.req.raw));
    return c.json(await renameRelationship(supabase(c.env), c.var.user.id, c.req.param('id'), dto.label));
  })
  .patch('/:id/pulse-pair', requireUser, async (c) => {
    const dto = validate<{ pairId?: string }>({ pairId: { type: 'string', optional: true } }, await readJson(c.req.raw));
    return c.json(await linkPulse(supabase(c.env), c.var.user.id, c.req.param('id'), dto.pairId ?? null));
  })
  .patch('/:id/archive', requireUser, async (c) => {
    const dto = validate<{ archived: boolean }>({ archived: { type: 'boolean' } }, await readJson(c.req.raw));
    return c.json(await setArchived(supabase(c.env), c.var.user.id, c.req.param('id'), dto.archived));
  })
  .post('/:id/notes', requireUser, async (c) => {
    const dto = validate<{ body: string }>(
      { body: { type: 'string', notEmpty: true, maxLength: 500 } },
      await readJson(c.req.raw),
    );
    return c.json(await addNote(supabase(c.env), c.var.user.id, c.req.param('id'), dto.body), 201);
  })
  .delete('/:id/notes/:noteId', requireUser, async (c) => {
    await deleteNote(supabase(c.env), c.var.user.id, c.req.param('id'), c.req.param('noteId'));
    return c.body(null, 200);
  })
  .delete('/:id', requireUser, async (c) => {
    await removeRelationship(supabase(c.env), c.var.user.id, c.req.param('id'));
    return c.body(null, 200);
  });
