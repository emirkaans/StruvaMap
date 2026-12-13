import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from './env';
import { HttpError, INTERNAL_BODY } from './lib/http';
import { limit } from './lib/rate-limit';
import {
  authRoutes,
  claimsRoutes,
  comparisonsRoutes,
  devicesRoutes,
  predictionsRoutes,
} from './routes/account';
import { adminRoutes } from './routes/admin';
import { pairsRoutes, pulseRoutes, relationshipsRoutes } from './routes/pulse';
import { contactRoutes, eventsRoutes, resultsRoutes, shareRoutes, testsRoutes } from './routes/public';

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

  // Paylaşım önizlemeleri sınır dışı: Netlify'ın vekil istekleri az sayıda
  // IP'den geldiği için genel sınıra takılırlardı (Nest'te @SkipThrottle).
  const defaultLimit = limit(30);
  app.use('*', (c, next) => (c.req.path.startsWith('/share/') ? next() : defaultLimit(c, next)));

  app.get('/health', (c) => c.json({ ok: true }));

  // Faz 1: herkese açık uçlar.
  app.route('/tests', testsRoutes);
  app.route('/results', resultsRoutes);
  app.route('/events', eventsRoutes);
  app.route('/contact', contactRoutes);
  app.route('/share', shareRoutes);

  // Faz 2: hesap, sahiplenme, cihaz, kıyaslama ve tahmin uçları.
  app.route('/auth', authRoutes);
  app.route('/claims', claimsRoutes);
  app.route('/devices', devicesRoutes);
  app.route('/comparisons', comparisonsRoutes);
  app.route('/predictions', predictionsRoutes);

  // Faz 3: nabız eşleşmeleri, günlük check-in ve ilişki haritası.
  app.route('/pairs', pairsRoutes);
  app.route('/pulse', pulseRoutes);
  app.route('/relationships', relationshipsRoutes);

  // Faz 5: admin paneli.
  app.route('/admin', adminRoutes);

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
