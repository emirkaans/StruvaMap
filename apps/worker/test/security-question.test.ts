import { beforeEach, describe, expect, it, vi } from 'vitest';
import { caller, resetFakeDb, tables } from './fake-db';

// Ayarlar ekranındaki güvenlik sorusu uçları: GET ve PUT /auth/me/security-question.

vi.mock('../src/lib/supabase', async () => {
  const { client } = await import('./fake-db');
  return { supabase: () => client };
});

// Şifre doğrulaması ayrı, geçici bir Supabase istemcisiyle yapılır.
const signIns: { email: string; password: string }[] = [];
const signOuts: number[] = [];
vi.mock('@supabase/supabase-js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createClient: () => ({
    auth: {
      signInWithPassword: async (creds: { email: string; password: string }) => {
        signIns.push(creds);
        return creds.password === 'dogru-sifre'
          ? { data: { session: {} }, error: null }
          : { data: { session: null }, error: { message: 'Invalid login credentials' } };
      },
      signOut: async () => {
        signOuts.push(1);
        return { error: null };
      },
    },
  }),
}));

const { createApp } = await import('../src/app');
const call = caller(createApp);

const body = { currentPassword: 'dogru-sifre', securityQuestion: '  İlk okulun?  ', securityAnswer: 'Atatürk İlkokulu' };

beforeEach(() => {
  resetFakeDb();
  signIns.length = 0;
  signOuts.length = 0;
  tables.profiles = [{ id: 'user-ayse', username: 'ayse', security_question: null, security_answer_hash: null }];
});

describe('güvenlik sorusu ayarı', () => {
  it('kayıtlı soru yoksa null döner, cevap hiç dönmez', async () => {
    const res = await call('/auth/me/security-question', { token: 'token-ayse' });
    expect(await res.json()).toEqual({ question: null });
  });

  it('mevcut şifre doğruysa soru kırpılıp kaydedilir, cevap hash olarak saklanır', async () => {
    const res = await call('/auth/me/security-question', { method: 'PUT', token: 'token-ayse', body });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ question: 'İlk okulun?' });
    expect(signIns).toEqual([{ email: 'ayse@users.struvamap.internal', password: 'dogru-sifre' }]);
    expect(signOuts).toHaveLength(1);
    const profile = tables.profiles[0];
    expect(profile.security_question).toBe('İlk okulun?');
    expect(String(profile.security_answer_hash)).toMatch(/^\$2a\$/);
    expect(profile.security_answer_hash).not.toContain('Atatürk');

    const read = await call('/auth/me/security-question', { token: 'token-ayse' });
    expect(await read.json()).toEqual({ question: 'İlk okulun?' });
  });

  it('mevcut şifre yanlışsa 401 ve hiçbir şey değişmez', async () => {
    const res = await call('/auth/me/security-question', {
      method: 'PUT',
      token: 'token-ayse',
      body: { ...body, currentPassword: 'yanlis-sifre' },
    });
    expect(await res.json()).toMatchObject({ statusCode: 401, message: 'Mevcut şifre yanlış.' });
    expect(tables.profiles[0].security_question).toBeNull();
  });

  it('misafir hesap (profili yok) 400 alır', async () => {
    const res = await call('/auth/me/security-question', { method: 'PUT', token: 'token-ali', body });
    expect(await res.json()).toMatchObject({ statusCode: 400, message: 'Güvenlik sorusu için önce hesap oluştur.' });
    expect(signIns).toHaveLength(0);
  });

  it('oturumsuz 401, kısa soru ve boş cevap 400', async () => {
    expect((await call('/auth/me/security-question', { method: 'PUT', body })).status).toBe(401);
    const bad = await call('/auth/me/security-question', {
      method: 'PUT',
      token: 'token-ayse',
      body: { currentPassword: 'dogru-sifre', securityQuestion: 'ne', securityAnswer: '' },
    });
    expect(((await bad.json()) as { message: string[] }).message).toEqual([
      'securityQuestion must be longer than or equal to 4 characters',
      'securityAnswer must be longer than or equal to 1 characters',
    ]);
  });
});
