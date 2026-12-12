import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';

// Faz 1 uçları: Supabase sorgu zinciri sahte bir istemciyle taklit edilir;
// her tablo için dönecek satırlar `tables` üzerinden verilir.

const tables: Record<string, unknown[]> = {};
const inserts: { table: string; row: unknown }[] = [];

function query(table: string) {
  let rows = [...(tables[table] ?? [])] as Record<string, unknown>[];
  const chain = {
    select: () => chain,
    eq: (col: string, val: unknown) => {
      rows = rows.filter((r) => r[col] === val);
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    single: async () => (rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'no rows' } }),
    insert: (row: unknown) => {
      inserts.push({ table, row });
      return { error: null, select: () => ({ single: async () => ({ data: row, error: null }) }) };
    },
    then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
  };
  return chain;
}

vi.mock('../src/lib/supabase', () => ({
  supabase: () => ({ from: (t: string) => query(t), auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { createApp } = await import('../src/app');

const rl = { limit: async () => ({ success: true }) } as unknown as RateLimit;
const env: Env = {
  SUPABASE_URL: 'https://example.supabase.co',
  WEB_ORIGIN: 'https://struvamap.com',
  SUPABASE_SERVICE_ROLE_KEY: 'test',
  ADMIN_EMAILS: '',
  RL_3: rl,
  RL_5: rl,
  RL_10: rl,
  RL_30: rl,
};

const RESULT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

beforeEach(() => {
  inserts.length = 0;
  tables.tests = [
    { id: 'work', definition: { id: 'work', name: 'İş', visible: false, indices: {} } },
    { id: 'friendship', definition: { id: 'friendship', name: 'Arkadaşlık', indices: {} } },
    { id: 'romantic', definition: { id: 'romantic', name: 'Romantik', indices: { power: { name: 'Güç' } } } },
  ];
  tables.results = [
    {
      id: RESULT_ID,
      test_id: 'romantic',
      session_id: 'gizli-oturum',
      user_id: 'gizli-kullanici',
      answers: {},
      score: { rsi: 66, indices: { power: 70 } },
      created_at: '2026-10-07T10:00:00Z',
    },
  ];
});

describe('faz 1 uçları', () => {
  it('testler sabit sırada döner, gizli test yalnızca all=true ile gelir', async () => {
    const res = await createApp().request('/tests', {}, env);
    expect(((await res.json()) as { id: string }[]).map((t) => t.id)).toEqual(['romantic', 'friendship']);
    const all = await createApp().request('/tests?all=true', {}, env);
    expect(((await all.json()) as { id: string }[]).map((t) => t.id)).toEqual(['romantic', 'friendship', 'work']);
  });

  it('olmayan test Nest ile aynı 404 mesajını verir', async () => {
    const res = await createApp().request('/tests/yok', {}, env);
    expect(await res.json()).toEqual({ message: 'Test bulunamadı: yok', error: 'Not Found', statusCode: 404 });
  });

  it('herkese açık sonuç session_id ve user_id taşımaz', async () => {
    const res = await createApp().request(`/results/${RESULT_ID}`, {}, env);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.id).toBe(RESULT_ID);
    expect(body).not.toHaveProperty('session_id');
    expect(body).not.toHaveProperty('user_id');
  });

  it('stats/total bir sonuç kimliği sanılmaz', async () => {
    const res = await createApp().request('/results/stats/total', {}, env);
    expect(res.status).toBe(200);
  });

  it('oturumsuz /results/mine 401 döner', async () => {
    const res = await createApp().request('/results/mine', {}, env);
    expect(await res.json()).toEqual({ message: 'Yetkilendirme başlığı eksik.', error: 'Unauthorized', statusCode: 401 });
  });

  it('olay kaydı 204 döner ve platformu User-Agent tan çıkarır', async () => {
    const res = await createApp().request(
      '/events',
      {
        method: 'POST',
        body: JSON.stringify({ name: 'result_view', sessionId: 's1' }),
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'okhttp/4.12.0' },
      },
      env,
    );
    expect(res.status).toBe(204);
    expect(inserts[0]).toEqual({
      table: 'events',
      row: { name: 'result_view', session_id: 's1', test_id: null, props: { platform: 'android' } },
    });
  });

  it('bot tuzağı dolu iletişim mesajı kaydedilmez ama 204 döner', async () => {
    const res = await createApp().request(
      '/contact',
      {
        method: 'POST',
        body: JSON.stringify({ topic: 'bug', message: 'Uygulama açılmıyor.', website: 'spam.example' }),
        headers: { 'Content-Type': 'application/json' },
      },
      env,
    );
    expect(res.status).toBe(204);
    expect(inserts).toHaveLength(0);
  });

  it('paylaşım önizlemesi sonuca özel başlık üretir, bozuk id genel sayfaya düşer', async () => {
    const ok = await createApp().request(`/share/r/${RESULT_ID}`, {}, env);
    expect(ok.headers.get('content-type')).toContain('text/html');
    const html = await ok.text();
    expect(html).toContain(`https://struvamap.com/result/${RESULT_ID}`);
    expect(html).toContain('Romantik:');

    const bad = await createApp().request('/share/d/<script>', {}, env);
    const fallback = await bad.text();
    expect(fallback).toContain('İlişkilerin görünmeyen yapısını haritalayın');
    expect(fallback).not.toContain('<script>"');
  });
});
