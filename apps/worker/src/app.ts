import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from './env';
import { HttpError, INTERNAL_BODY } from './lib/http';
import { limit } from './lib/rate-limit';

// API'nin bütün uçları buraya modül modül eklenir (bkz. README.md taşıma
// planı). Uygulama Nest'teki gibi davranır: aynı CORS kuralı, IP başına
// dakikada 30 istek genel sınırı ve aynı hata cevapları.
export function createApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Taşıma sırasında bir cevabın Render'dan mı Worker'dan mı geldiğini ayırt etmek için.
  app.use('*', async (c, next) => {
    await next();
    c.header('x-struva-backend', 'worker');
  });

  app.use('*', async (c, next) => {
    const origins = c.env.WEB_ORIGIN.split(',').map((o) => o.trim());
    return cors({ origin: origins })(c, next);
  });

  app.use('*', limit(30));

  app.get('/health', (c) => c.json({ ok: true }));

  app.notFound((c) =>
    c.json({ message: `Cannot ${c.req.method} ${c.req.path}`, error: 'Not Found', statusCode: 404 }, 404),
  );

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(err.toJSON(), err.status as 400 | 401 | 403 | 404 | 409 | 429 | 500);
    }
    console.error(err);
    return c.json(INTERNAL_BODY, 500);
  });

  return app;
}
