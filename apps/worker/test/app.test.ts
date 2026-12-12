import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Env } from '../src/env';
import { notFound } from '../src/lib/http';
import { limit, routeKey } from '../src/lib/rate-limit';
import { readJson, validate } from '../src/lib/validate';

// Cevapların Render'daki Nest API ile aynı biçimde olduğunu doğrular; web ve
// Android hata metnini bu alanlardan okuyor.

function env(allow = true): Env {
  const rl = { limit: async () => ({ success: allow }) } as unknown as RateLimit;
  return {
    SUPABASE_URL: 'https://example.supabase.co',
    WEB_ORIGIN: 'https://struvamap.com,https://www.struvamap.com',
    SUPABASE_SERVICE_ROLE_KEY: 'test',
    ADMIN_EMAILS: '',
    RL_3: rl,
    RL_5: rl,
    RL_10: rl,
    RL_30: rl,
  };
}

function appWithTestRoutes() {
  const app = createApp();
  app.get('/boom', () => {
    throw new Error('relation "x" does not exist');
  });
  app.get('/missing', () => {
    throw notFound('Sonuç bulunamadı.');
  });
  app.post('/test-contact', limit(3), async (c) => {
    const body = validate<{ topic: string; message: string }>(
      {
        topic: { in: ['data_request', 'feedback', 'bug', 'other'] },
        message: { type: 'string', minLength: 10, maxLength: 2000 },
        replyEmail: { optional: true, email: true, maxLength: 200 },
        page: { type: 'int', optional: true, toNumber: true, min: 1, default: 1 },
      },
      await readJson(c.req.raw),
    );
    return c.json(body);
  });
  return app;
}

describe('worker app', () => {
  it('bilinmeyen yol Nest gibi 404 döner', async () => {
    const res = await createApp().request('/nope', {}, env());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Cannot GET /nope', error: 'Not Found', statusCode: 404 });
  });

  it('HttpError mesajı Nest biçiminde döner', async () => {
    const res = await appWithTestRoutes().request('/missing', {}, env());
    expect(await res.json()).toEqual({ message: 'Sonuç bulunamadı.', error: 'Not Found', statusCode: 404 });
  });

  it('beklenmeyen hata ayrıntı sızdırmaz', async () => {
    const res = await appWithTestRoutes().request('/boom', {}, env());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ statusCode: 500, message: 'Internal server error' });
  });

  it('doğrulama mesajları class-validator ile aynı', async () => {
    const res = await appWithTestRoutes().request(
      '/test-contact',
      { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } },
      env(),
    );
    expect(res.status).toBe(400);
    // Render'daki API'nin aynı isteğe verdiği cevap.
    expect(await res.json()).toEqual({
      message: [
        'topic must be one of the following values: data_request, feedback, bug, other',
        'message must be shorter than or equal to 2000 characters',
        'message must be longer than or equal to 10 characters',
        'message must be a string',
      ],
      error: 'Bad Request',
      statusCode: 400,
    });
  });

  it('şemada olmayan alanlar atılır, isteğe bağlı alan boşsa atlanır', async () => {
    const res = await appWithTestRoutes().request(
      '/test-contact',
      {
        method: 'POST',
        body: JSON.stringify({ topic: 'bug', message: 'Uygulama açılmıyor.', admin: true }),
        headers: { 'Content-Type': 'application/json' },
      },
      env(),
    );
    expect(await res.json()).toEqual({ topic: 'bug', message: 'Uygulama açılmıyor.', page: 1 });
  });

  it('sınır aşılınca Nest throttler gibi 429 döner', async () => {
    const res = await createApp().request('/health', {}, env(false));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ statusCode: 429, message: 'ThrottlerException: Too Many Requests' });
  });

  it('CORS yalnızca web adreslerine izin verir', async () => {
    const ok = await createApp().request('/health', { headers: { Origin: 'https://struvamap.com' } }, env());
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://struvamap.com');
    const other = await createApp().request('/health', { headers: { Origin: 'https://evil.example' } }, env());
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('cevaplar Worker işaretini taşır', async () => {
    const res = await createApp().request('/health', {}, env());
    expect(res.headers.get('x-struva-backend')).toBe('worker');
  });

  it('sınır sayacı kimlik içeren yolları tek uç sayar', () => {
    expect(routeKey('GET', '/results/7c9e6679-7425-40de-944b-e07fc1f90ae7')).toBe('GET /results/:id');
    expect(routeKey('GET', '/results/stats/total')).toBe('GET /results/stats/total');
  });
});
