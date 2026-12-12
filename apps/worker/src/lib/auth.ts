import type { User } from '@supabase/supabase-js';
import { createMiddleware } from 'hono/factory';
import type { AppEnv, Env } from '../env';
import { unauthorized } from './http';
import { supabase } from './supabase';

function bearer(header: string | undefined): string | undefined {
  return header?.startsWith('Bearer ') ? header.slice(7) : undefined;
}

// Nest'teki getOptionalUser: token yoksa ya da geçersizse null döner, çağıran
// taraf (web'in anonim akışı) devam eder.
export async function getOptionalUser(env: Env, authorization: string | undefined): Promise<User | null> {
  const token = bearer(authorization);
  if (!token) return null;
  const { data, error } = await supabase(env).auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

async function requiredUser(env: Env, authorization: string | undefined): Promise<User> {
  const token = bearer(authorization);
  if (!token) throw unauthorized('Yetkilendirme başlığı eksik.');
  const { data, error } = await supabase(env).auth.getUser(token);
  if (error || !data.user) throw unauthorized('Oturum geçersiz.');
  return data.user;
}

// Nest'teki UserGuard: geçerli bir Supabase oturumu şart; kullanıcı c.var.user'a yazılır.
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  c.set('user', await requiredUser(c.env, c.req.header('authorization')));
  await next();
});

// Nest'teki AdminGuard: oturum ve ADMIN_EMAILS listesinde bir e-posta.
export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const user = await requiredUser(c.env, c.req.header('authorization'));
  const admins = new Set(
    (c.env.ADMIN_EMAILS ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
  const email = user.email?.toLowerCase();
  if (!email || !admins.has(email)) throw unauthorized('Bu hesabın admin yetkisi yok.');
  c.set('adminUser', user);
  await next();
});
