import { Hono } from 'hono';
import { computeProfileLabel, getConversationPrompts } from '@struva/shared';
import type { AppEnv } from '../env';
import { getOptionalUser, requireUser } from '../lib/auth';
import { limit } from '../lib/rate-limit';
import { supabase } from '../lib/supabase';
import { readJson, validate } from '../lib/validate';
import { CONTACT_TOPICS, createContactMessage, type CreateContactMessage } from '../services/contact';
import { EVENT_NAMES, platformFromUserAgent, trackEvent, type TrackEvent } from '../services/events';
import {
  countResults,
  findResult,
  findResultsBySession,
  findResultsByUser,
  submitResult,
  toPublicResult,
  type SubmitResult,
} from '../services/results';
import { getTest, listTests } from '../services/tests';

// Faz 1: web sitesinin kullandığı herkese açık uçlar (Nest'teki tests,
// results, share, events modülleri ve iletişim formu).

// --- /tests ---
export const testsRoutes = new Hono<AppEnv>()
  .get('/', async (c) => c.json(await listTests(supabase(c.env), c.req.query('all') === 'true')))
  // Konuşma kartları koda bağlı (packages/shared), test tanımına değil.
  .get('/:testId/conversation-prompts', (c) => c.json(getConversationPrompts(c.req.param('testId'))))
  .get('/:testId', async (c) => c.json(await getTest(supabase(c.env), c.req.param('testId'))));

// --- /results ---
export const resultsRoutes = new Hono<AppEnv>()
  .post('/', limit(5), async (c) => {
    const dto = validate<SubmitResult>(
      {
        testId: { type: 'string', notEmpty: true },
        sessionId: { type: 'string', notEmpty: true },
        answers: { type: 'object' },
        contextAnswers: { type: 'object', optional: true },
      },
      await readJson(c.req.raw),
    );
    const user = await getOptionalUser(c.env, c.req.header('authorization'));
    return c.json(await submitResult(supabase(c.env), dto, user), 201);
  })
  // Mobil "Geçmiş": testId verilmezse kullanıcının bütün sonuçları.
  .get('/mine', requireUser, async (c) => {
    const query = validate<{ testId?: string }>(
      { testId: { type: 'string', optional: true, notEmpty: true } },
      c.req.query(),
    );
    return c.json(await findResultsByUser(supabase(c.env), c.var.user.id, query.testId));
  })
  // Anasayfadaki "bugüne kadar" sayısı; yalnızca toplam.
  .get('/stats/total', async (c) => c.json({ total: await countResults(supabase(c.env)) }))
  .get('/', async (c) => {
    const query = validate<{ sessionId: string; testId: string }>(
      { sessionId: { type: 'string', notEmpty: true }, testId: { type: 'string', notEmpty: true } },
      c.req.query(),
    );
    const rows = await findResultsBySession(supabase(c.env), query.sessionId, query.testId);
    return c.json(rows.map(toPublicResult));
  })
  .get('/:id', async (c) => c.json(toPublicResult(await findResult(supabase(c.env), c.req.param('id')))));

// --- /events ---
// sendBeacon gövdeyi beklemeden yollar; 204 dönüp kapatılır.
export const eventsRoutes = new Hono<AppEnv>().post('/', async (c) => {
  const dto = validate<TrackEvent>(
    {
      name: { type: 'string', in: EVENT_NAMES },
      sessionId: { type: 'string', notEmpty: true, maxLength: 64 },
      testId: { type: 'string', optional: true, maxLength: 64 },
      props: { type: 'object', optional: true },
    },
    await readJson(c.req.raw),
  );
  await trackEvent(supabase(c.env), dto, platformFromUserAgent(c.req.header('user-agent')));
  return c.body(null, 204);
});

// --- /contact ---
// Kimliksiz; spam'e karşı IP başına dakikada 3 mesaj ve formdaki bot tuzağı.
export const contactRoutes = new Hono<AppEnv>().post('/', limit(3), async (c) => {
  const dto = validate<CreateContactMessage>(
    {
      topic: { in: CONTACT_TOPICS },
      message: { type: 'string', minLength: 10, maxLength: 2000 },
      replyEmail: { optional: true, email: true, maxLength: 200 },
      reference: { type: 'string', optional: true, maxLength: 500 },
      website: { type: 'string', optional: true, maxLength: 200 },
    },
    await readJson(c.req.raw),
  );
  await createContactMessage(supabase(c.env), dto, platformFromUserAgent(c.req.header('user-agent')));
  return c.body(null, 204);
});

// --- /share ---
// Paylaşım önizlemesi. Site tek sayfalık uygulama olduğu için WhatsApp, X gibi
// servislerin bot'ları sonuç linkinde yalnızca genel başlığı görür. Netlify,
// struvamap.com/r/:id ve /d/:id isteklerini buraya iletir (bkz.
// apps/web/public/_redirects): bot'lar sonuca özel başlığı okur, tarayıcılar
// asıl sayfaya yönlendirilir. Genel istek sınırı dışında (bkz. app.ts).

const SITE_URL = 'https://struvamap.com';
const OG_IMAGE = `${SITE_URL}/og-image.jpg`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function sharePage(meta: { title: string; description: string; target: string }): string {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const target = escapeHtml(meta.target);
  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<meta name="description" content="${description}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="StruvaMap" />
<meta property="og:url" content="${target}" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${description}" />
<meta property="og:image" content="${OG_IMAGE}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:locale" content="tr_TR" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${title}" />
<meta name="twitter:description" content="${description}" />
<meta name="twitter:image" content="${OG_IMAGE}" />
<link rel="canonical" href="${target}" />
<meta http-equiv="refresh" content="0; url=${target}" />
</head>
<body style="background:#0b0c10;color:#ecedef;font-family:sans-serif">
<p><a href="${target}" style="color:#5470ff">StruvaMap'e devam et</a></p>
<script>location.replace(${JSON.stringify(meta.target)});</script>
</body>
</html>`;
}

const FALLBACK = {
  title: 'StruvaMap · İlişkilerin görünmeyen yapısını haritalayın',
  description: 'İlişkilerinizin emek, karar, güç ve özerklik dengesini haritalayan ücretsiz test.',
};

const SHARE_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' };

async function loadShare(env: AppEnv['Bindings'], id: string) {
  if (!UUID.test(id)) return null;
  try {
    const db = supabase(env);
    const result = await findResult(db, id);
    const test = await getTest(db, result.test_id);
    return { testId: test.id, testName: test.name, profile: computeProfileLabel(test.indices, result.score.indices) };
  } catch {
    return null;
  }
}

export const shareRoutes = new Hono<AppEnv>()
  .get('/r/:id', async (c) => {
    const id = c.req.param('id');
    const loaded = await loadShare(c.env, id);
    const html = loaded
      ? sharePage({
          title: `${loaded.profile.title} · StruvaMap`,
          description: `${loaded.testName}: ${loaded.profile.description} Kendi ilişkinin yapısını da gör.`,
          target: `${SITE_URL}/result/${encodeURIComponent(id)}`,
        })
      : sharePage({ ...FALLBACK, target: SITE_URL });
    return c.body(html, 200, SHARE_HEADERS);
  })
  .get('/d/:id', async (c) => {
    const id = c.req.param('id');
    const loaded = await loadShare(c.env, id);
    const html = loaded
      ? sharePage({
          title: 'Birlikte haritalayalım · StruvaMap',
          description: `${loaded.testName} testini çöz; sonuçlarınız yan yana kıyaslansın ve aynı ilişkiyi nasıl farklı yaşadığınız görünür olsun.`,
          target: `${SITE_URL}/test/${encodeURIComponent(loaded.testId)}?compareWith=${encodeURIComponent(id)}`,
        })
      : sharePage({ ...FALLBACK, target: SITE_URL });
    return c.body(html, 200, SHARE_HEADERS);
  });
