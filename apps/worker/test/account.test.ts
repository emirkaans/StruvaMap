import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';

// Faz 2 uçları: sahte Supabase istemcisi select, filtre, update, upsert ve
// admin çağrılarını tablo dizileri üzerinde taklit eder.

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const writes: { table: string; op: string; value: unknown }[] = [];
const adminCalls: { op: string; args: unknown[] }[] = [];
const USERS: Record<string, { id: string; email: string }> = {
  'token-ayse': { id: 'user-ayse', email: 'ayse@users.struvamap.internal' },
  'token-ali': { id: 'user-ali', email: 'ali@users.struvamap.internal' },
};

function query(table: string) {
  let rows = [...(tables[table] ?? [])];
  let update: Row | null = null;
  let removing = false;
  const apply = () => {
    if (removing) {
      tables[table] = (tables[table] ?? []).filter((r) => !rows.includes(r));
      writes.push({ table, op: 'delete', value: rows.length });
    }
    if (update) {
      for (const row of rows) Object.assign(row, update);
      writes.push({ table, op: 'update', value: update });
    }
    return rows;
  };
  const one = async () => {
    const result = apply();
    return { data: result[0] ?? null, error: null };
  };
  const chain = {
    select: () => chain,
    eq: (col: string, val: unknown) => {
      rows = rows.filter((r) => r[col] === val);
      return chain;
    },
    is: (col: string, val: unknown) => {
      rows = rows.filter((r) => (r[col] ?? null) === val);
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      rows = rows.filter((r) => vals.includes(r[col]));
      return chain;
    },
    or: (filter: string) => {
      const ids = [...filter.matchAll(/(?:eq\.|in\.\()([^,)]+)/g)].map((m) => m[1]);
      rows = rows.filter((r) => ids.includes(r.result_id_a as string) || ids.includes(r.result_id_b as string));
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    single: async () => {
      const result = apply();
      return result[0] ? { data: result[0], error: null } : { data: null, error: { message: 'no rows' } };
    },
    maybeSingle: one,
    delete: () => {
      removing = true;
      return chain;
    },
    update: (value: Row) => {
      update = value;
      return chain;
    },
    insert: (row: Row) => {
      writes.push({ table, op: 'insert', value: row });
      const stored = { id: `${table}-yeni`, created_at: '2026-12-13T10:00:00Z', ...row };
      (tables[table] ??= []).push(stored);
      return { error: null, select: () => ({ single: async () => ({ data: stored, error: null }) }) };
    },
    upsert: (row: Row) => {
      writes.push({ table, op: 'upsert', value: row });
      return {
        error: null,
        select: () => ({ single: async () => ({ data: { created_at: 'x', ...row }, error: null }) }),
      };
    },
    then: (resolve: (v: unknown) => void) => resolve({ data: apply(), error: null }),
  };
  return chain;
}

const admin = {
  createUser: async (...args: unknown[]) => {
    adminCalls.push({ op: 'createUser', args });
    return { data: { user: { id: 'user-yeni' } }, error: null };
  },
  updateUserById: async (...args: unknown[]) => {
    adminCalls.push({ op: 'updateUserById', args });
    return { data: {}, error: null };
  },
  deleteUser: async (...args: unknown[]) => {
    adminCalls.push({ op: 'deleteUser', args });
    return { data: {}, error: null };
  },
};

// Veritabanındaki pgcrypto fonksiyonlarının taklidi: hash "$2a$<normalize>"
// olur, doğrulama aynı normalizasyonla karşılaştırır.
const normalize = (answer: string) => answer.trim().toLowerCase();
const rpcCalls: { fn: string; args: Record<string, string> }[] = [];
async function rpc(fn: string, args: Record<string, string>) {
  rpcCalls.push({ fn, args });
  if (fn === 'hash_security_answer') return { data: `$2a$${normalize(args.p_answer)}`, error: null };
  if (fn === 'verify_security_answer') {
    const profile = (tables.profiles ?? []).find(
      (p) => p.username === args.p_username.toLowerCase() && p.security_answer_hash === `$2a$${normalize(args.p_answer)}`,
    );
    return { data: profile?.id ?? null, error: null };
  }
  return { data: null, error: { message: `bilinmeyen fonksiyon ${fn}` } };
}

vi.mock('../src/lib/supabase', () => ({
  supabase: () => ({
    from: (t: string) => query(t),
    rpc,
    auth: {
      getUser: async (token: string) => ({ data: { user: USERS[token] ?? null }, error: null }),
      admin,
    },
  }),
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

const waitUntil: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => waitUntil.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;

function call(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  return createApp().request(
    path,
    { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) },
    env,
    ctx,
  );
}

beforeEach(() => {
  writes.length = 0;
  adminCalls.length = 0;
  rpcCalls.length = 0;
  waitUntil.length = 0;
  for (const key of Object.keys(tables)) delete tables[key];
  tables.tests = [{ id: 'romantic', definition: { id: 'romantic', dimensions: { emek: {}, karar: {} } } }];
  const score = { dimensions: { emek: 60, karar: 40 }, indices: {} };
  tables.results = [
    { id: 'r-web', test_id: 'romantic', session_id: 'tarayici-1', user_id: null, score },
    { id: 'r-ayse', test_id: 'romantic', session_id: 's-ayse', user_id: 'user-ayse', score },
    { id: 'r-ali', test_id: 'romantic', session_id: 's-ali', user_id: 'user-ali', score },
  ];
  tables.profiles = [
    { id: 'user-ayse', username: 'ayse', security_question: 'İlk evcil hayvanın?', security_answer_hash: '$2a$pamuk' },
  ];
});

describe('auth', () => {
  it('kayıt gövdesi class-validator ile aynı mesajları üretir', async () => {
    const res = await call('/auth/register', { method: 'POST', body: { username: 'a', password: 'kisa', securityAnswer: 5 } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string[] }).message).toEqual([
      'Kullanıcı adı 3-20 karakter olmalı, sadece harf/rakam/._- içerebilir.',
      'password must be longer than or equal to 8 characters',
      'securityAnswer must be longer than or equal to 1 and shorter than or equal to 200 characters',
      'securityAnswer must be a string',
    ]);
  });

  it('alınmış kullanıcı adı 409, yeni kullanıcı adı 201 döner', async () => {
    const taken = await call('/auth/register', { method: 'POST', body: { username: 'AYSE', password: '12345678' } });
    expect(taken.status).toBe(409);
    const ok = await call('/auth/register', { method: 'POST', body: { username: 'Mehmet', password: '12345678' } });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ id: 'user-yeni', username: 'mehmet' });
    expect(adminCalls[0].args[0]).toMatchObject({ email: 'mehmet@users.struvamap.internal', email_confirm: true });
  });

  it('güvenlik cevabı veritabanında hash lenir, düz metin profile yazılmaz', async () => {
    const res = await call('/auth/register', {
      method: 'POST',
      body: { username: 'mehmet', password: '12345678', securityQuestion: 'İlk okulun?', securityAnswer: ' Atatürk ' },
    });
    expect(res.status).toBe(201);
    expect(rpcCalls).toEqual([{ fn: 'hash_security_answer', args: { p_answer: ' Atatürk ' } }]);
    const profile = writes.find((w) => w.table === 'profiles')?.value as Row;
    expect(profile.security_answer_hash).toBe('$2a$atatürk');
    expect(JSON.stringify(profile)).not.toContain('Atatürk');
  });

  it('güvenlik sorusu cevapsız gelirse reddedilir', async () => {
    const res = await call('/auth/register', {
      method: 'POST',
      body: { username: 'mehmet', password: '12345678', securityQuestion: 'Soru nedir?' },
    });
    expect(await res.json()).toMatchObject({ message: 'Güvenlik sorusu ve cevabı birlikte gönderilmeli.' });
  });

  it('güvenlik sorusu: eksik parametre 400, tanımsız kullanıcı 404', async () => {
    expect((await call('/auth/security-question')).status).toBe(400);
    expect((await call('/auth/security-question?username=yok')).status).toBe(404);
    expect(await (await call('/auth/security-question?username=AYSE')).json()).toEqual({ question: 'İlk evcil hayvanın?' });
  });

  it('şifre sıfırlama cevabı büyük-küçük harf ve boşluktan bağımsız doğrular', async () => {
    const wrong = await call('/auth/reset-password', {
      method: 'POST',
      body: { username: 'ayse', securityAnswer: 'boncuk', newPassword: 'yenisifre1' },
    });
    expect(wrong.status).toBe(401);
    const ok = await call('/auth/reset-password', {
      method: 'POST',
      body: { username: 'Ayse', securityAnswer: ' PAMUK ', newPassword: 'yenisifre1' },
    });
    expect(ok.status).toBe(201);
    expect(adminCalls).toEqual([{ op: 'updateUserById', args: ['user-ayse', { password: 'yenisifre1' }] }]);
  });

  it('kullanıcı adı değişimi oturum ister ve kendi adını tekrar almaya izin verir', async () => {
    expect((await call('/auth/username', { method: 'PATCH', body: { newUsername: 'x' } })).status).toBe(401);
    const res = await call('/auth/username', { method: 'PATCH', body: { newUsername: 'Ayse' }, token: 'token-ayse' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: 'ayse' });
  });

  it('hesap silme kullanıcının sonuçlarını ve auth kaydını siler', async () => {
    const res = await call('/auth/me', { method: 'DELETE', token: 'token-ayse' });
    expect(res.status).toBe(200);
    expect(adminCalls).toEqual([{ op: 'deleteUser', args: ['user-ayse'] }]);
    expect(tables.results.map((r) => r.id)).toEqual(['r-web', 'r-ali']);
    expect(writes.map((w) => `${w.table} ${w.op}`)).toEqual(['comparisons delete', 'results delete']);
  });
});

describe('claims', () => {
  it('kod yalnızca sonucu çözen tarayıcıya verilir', async () => {
    const other = await call('/claims', { method: 'POST', body: { resultId: 'r-web', sessionId: 'baska' } });
    expect(other.status).toBe(404);
    const owned = await call('/claims', { method: 'POST', body: { resultId: 'r-ayse', sessionId: 's-ayse' } });
    expect(owned.status).toBe(409);
    const ok = await call('/claims', { method: 'POST', body: { resultId: 'r-web', sessionId: 'tarayici-1' } });
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as { token: string; expiresAt: string };
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it('kod kullanılınca sonuç hesaba bağlanır, ikinci kullanım reddedilir', async () => {
    tables.claim_tokens = [
      { token: 'kod-1', result_id: 'r-web', claimed_at: null, expires_at: '2999-01-01T00:00:00Z' },
    ];
    const ok = await call('/claims/redeem', { method: 'POST', body: { token: 'kod-1' }, token: 'token-ali' });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ resultId: 'r-web' });
    expect(tables.results[0].user_id).toBe('user-ali');

    const again = await call('/claims/redeem', { method: 'POST', body: { token: 'kod-1' }, token: 'token-ayse' });
    expect(await again.json()).toMatchObject({ statusCode: 400, message: 'Bu kod zaten kullanılmış.' });
  });

  it('süresi dolmuş kod reddedilir', async () => {
    tables.claim_tokens = [
      { token: 'eski', result_id: 'r-web', claimed_at: null, expires_at: '2020-01-01T00:00:00Z' },
    ];
    const res = await call('/claims/redeem', { method: 'POST', body: { token: 'eski' }, token: 'token-ali' });
    expect(await res.json()).toMatchObject({ message: 'Kodun süresi dolmuş.' });
  });
});

describe('devices', () => {
  it('başkasının sonucuna token yazılamaz; kendi sonucuna 201 ve boş gövde', async () => {
    const other = await call('/devices/register', {
      method: 'POST',
      body: { resultId: 'r-ali', fcmToken: 'fcm' },
      token: 'token-ayse',
    });
    expect(other.status).toBe(404);
    const ok = await call('/devices/register', {
      method: 'POST',
      body: { resultId: 'r-ayse', fcmToken: 'fcm' },
      token: 'token-ayse',
    });
    expect(ok.status).toBe(201);
    expect(await ok.text()).toBe('');
  });
});

describe('comparisons', () => {
  it('kıyaslama oluşur ve davet edenin token ı varsa bildirim arka planda gider', async () => {
    tables.push_tokens = [{ result_id: 'r-ayse', fcm_token: 'fcm-ayse' }];
    const res = await call('/comparisons', { method: 'POST', body: { resultIdA: 'r-ayse', resultIdB: 'r-ali' } });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ test_id: 'romantic', result_id_a: 'r-ayse', result_id_b: 'r-ali' });
    expect(waitUntil).toHaveLength(1);
  });

  it('henüz kıyaslama yoksa by-result 200 ve boş gövde döner', async () => {
    const res = await call('/comparisons/by-result/r-web');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('kıyaslama sonuçları herkese açık biçimde ve tahmin özetiyle döner', async () => {
    tables.comparisons = [{ id: 'c1', test_id: 'romantic', result_id_a: 'r-ayse', result_id_b: 'r-ali' }];
    tables.predictions = [{ result_id: 'r-ayse', dimensions: { emek: 60, karar: 40 } }];
    const body = (await (await call('/comparisons/by-result/r-ali')).json()) as Record<string, any>;
    expect(body.id).toBe('c1');
    expect(body.a).not.toHaveProperty('session_id');
    expect(body.predictions.a).not.toBeNull();
    expect(body.predictions.b).toBeNull();
  });
});

describe('predictions', () => {
  it('başkasının sonucu için tahmin 403', async () => {
    const res = await call('/predictions', {
      method: 'POST',
      body: { resultId: 'r-ali', dimensions: { emek: 50, karar: 50 } },
      token: 'token-ayse',
    });
    expect(await res.json()).toEqual({ message: 'Bu sonuç sana ait değil.', error: 'Forbidden', statusCode: 403 });
  });

  it('eksik boyut ve aralık dışı değer reddedilir, geçerli tahmin kaydedilir', async () => {
    const missing = await call('/predictions', {
      method: 'POST',
      body: { resultId: 'r-ayse', dimensions: { emek: 50 } },
      token: 'token-ayse',
    });
    expect(await missing.json()).toMatchObject({ message: 'Tahmin tüm boyutları içermeli: emek, karar' });
    const range = await call('/predictions', {
      method: 'POST',
      body: { resultId: 'r-ayse', dimensions: { emek: 50, karar: 101 } },
      token: 'token-ayse',
    });
    expect(await range.json()).toMatchObject({ message: 'Geçersiz tahmin değeri (karar): 0-100 arası tam sayı olmalı.' });
    const ok = await call('/predictions', {
      method: 'POST',
      body: { resultId: 'r-ayse', dimensions: { emek: 50, karar: 70 } },
      token: 'token-ayse',
    });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ resultId: 'r-ayse', dimensions: { emek: 50, karar: 70 } });
  });

  it('kıyaslama çıktıktan sonra tahmin değiştirilemez', async () => {
    tables.comparisons = [{ id: 'c1', test_id: 'romantic', result_id_a: 'r-ayse', result_id_b: 'r-ali' }];
    const res = await call('/predictions', {
      method: 'POST',
      body: { resultId: 'r-ayse', dimensions: { emek: 50, karar: 70 } },
      token: 'token-ayse',
    });
    expect(res.status).toBe(409);
  });

  it('tahmin yoksa 200 ve boş gövde', async () => {
    const res = await call('/predictions/by-result/r-ayse', { token: 'token-ayse' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });
});
