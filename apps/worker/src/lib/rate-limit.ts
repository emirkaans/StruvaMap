import { createMiddleware } from 'hono/factory';
import type { AppEnv, Env } from '../env';
import { TOO_MANY_REQUESTS_BODY } from './http';

// Nest'teki @nestjs/throttler'ın karşılığı. Orada her uç için IP başına
// dakikada 30 istek varsayılandı, bazı uçlar @Throttle ile daha sıkı sınır
// alıyordu. Burada da her istek önce 30'luk genel sınırdan geçer (bkz.
// app.ts), sıkı sınırı olan uç ayrıca limit(n) ile işaretlenir.

export type Limit = 3 | 5 | 10 | 30;

function binding(env: Env, limit: Limit): RateLimit {
  switch (limit) {
    case 3:
      return env.RL_3;
    case 5:
      return env.RL_5;
    case 10:
      return env.RL_10;
    case 30:
      return env.RL_30;
  }
}

// Gerçek istemci IP'si: Cloudflare kendisi yazar, istemcinin gönderdiği değeri ezer.
export function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? 'unknown';
}

// Nest throttler'ı sayacı uç başına tutuyordu. Kimlik içeren yol parçaları
// (UUID, sayı, uzun kodlar) tek bir yer tutucuya indirilir ki /results/a ve
// /results/b aynı ucun sayacını paylaşsın.
export function routeKey(method: string, path: string): string {
  const normalized = path
    .split('/')
    .map((part) => (/^[0-9a-f-]{16,}$/i.test(part) || /^\d+$/.test(part) || part.length > 24 ? ':id' : part))
    .join('/');
  return `${method} ${normalized}`;
}

async function allowed(env: Env, limit: Limit, request: Request, method: string, path: string): Promise<boolean> {
  const { success } = await binding(env, limit).limit({ key: `${clientIp(request)} ${routeKey(method, path)}` });
  return success;
}

export const limit = (n: Limit) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!(await allowed(c.env, n, c.req.raw, c.req.method, c.req.path))) {
      return c.json(TOO_MANY_REQUESTS_BODY, 429);
    }
    await next();
  });
