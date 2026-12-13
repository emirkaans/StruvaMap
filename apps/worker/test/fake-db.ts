import type { Env } from '../src/env';

// Testlerde kullanılan sahte Supabase istemcisi: select, filtre, insert,
// update, upsert, delete, rpc ve admin çağrılarını bellekteki tablo
// dizileri üzerinde taklit eder. Test dosyaları kendi vi.mock'larında
// `client`ı döndürür ve satırları `tables` üzerinden verir.

export type Row = Record<string, unknown>;
export const tables: Record<string, Row[]> = {};
export const writes: { table: string; op: string; value: unknown }[] = [];
export const adminCalls: { op: string; args: unknown[] }[] = [];
export const rpcCalls: { fn: string; args: Record<string, string> }[] = [];
export const waitUntil: Promise<unknown>[] = [];
// Bir sonraki insert'lerin hata kodları (ör. '23505' unique_violation), sırayla tüketilir.
export const insertErrors: string[] = [];
// Testin taklit ettiği SQL fonksiyonları (ör. admin_users); hash fonksiyonları yerleşik.
export const rpcHandlers: Record<string, (args: Record<string, unknown>) => unknown> = {};

export const USERS: Record<string, { id: string; email: string }> = {
  'token-admin': { id: 'user-admin', email: 'Admin@Example.com' },
  'token-ayse': { id: 'user-ayse', email: 'ayse@users.struvamap.internal' },
  'token-ali': { id: 'user-ali', email: 'ali@users.struvamap.internal' },
  'token-can': { id: 'user-can', email: 'can@users.struvamap.internal' },
};

// PostgREST'in or() sözdiziminin testlerde geçen kısmı: "kolon.eq.değer" ve
// "kolon.in.(a,b)" koşullarından herhangi biri tutan satırlar.
function orFilter(filter: string): (row: Row) => boolean {
  const conditions = [...filter.matchAll(/(\w+)\.(eq|in)\.(\([^)]*\)|[^,]+)/g)].map(([, col, op, raw]) => ({
    col,
    values: op === 'in' ? raw.slice(1, -1).split(',') : [raw],
  }));
  return (row) => conditions.some(({ col, values }) => values.includes(String(row[col])));
}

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
    gte: (col: string, val: string) => {
      rows = rows.filter((r) => String(r[col]) >= val);
      return chain;
    },
    lt: (col: string, val: string) => {
      rows = rows.filter((r) => String(r[col]) < val);
      return chain;
    },
    or: (filter: string) => {
      rows = rows.filter(orFilter(filter));
      return chain;
    },
    not: (col: string, _op: 'is', _val: null) => {
      rows = rows.filter((r) => r[col] != null);
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    range: () => chain,
    single: async () => {
      const result = apply();
      return result[0] ? { data: result[0], error: null } : { data: null, error: { message: 'no rows' } };
    },
    maybeSingle: async () => ({ data: apply()[0] ?? null, error: null }),
    delete: () => {
      removing = true;
      return chain;
    },
    update: (value: Row) => {
      update = value;
      return chain;
    },
    insert: (row: Row) => {
      const code = insertErrors.shift();
      if (code) {
        const error = { code, message: `insert hatası ${code}` };
        return { error, select: () => ({ single: async () => ({ data: null, error }) }) };
      }
      writes.push({ table, op: 'insert', value: row });
      const stored = { id: `${table}-yeni`, created_at: '2026-12-13T10:00:00Z', ...row };
      (tables[table] ??= []).push(stored);
      return { error: null, select: () => ({ single: async () => ({ data: stored, error: null }) }) };
    },
    // Dizi de alır; ignoreDuplicates verilirse onConflict kolonları aynı olan
    // mevcut satır korunur (Postgres'teki "on conflict do nothing").
    upsert: (input: Row | Row[], options: { onConflict?: string; ignoreDuplicates?: boolean } = {}) => {
      const list = Array.isArray(input) ? input : [input];
      writes.push({ table, op: 'upsert', value: input });
      const keys = options.onConflict?.split(',') ?? [];
      for (const row of list) {
        const existing = (tables[table] ?? []).find((r) => keys.length > 0 && keys.every((k) => r[k] === row[k]));
        if (existing && options.ignoreDuplicates) continue;
        if (existing) Object.assign(existing, row);
        else (tables[table] ??= []).push({ id: `${table}-${(tables[table] ?? []).length + 1}`, ...row });
      }
      return {
        error: null,
        select: () => ({ single: async () => ({ data: { created_at: 'x', ...list[0] }, error: null }) }),
      };
    },
    then: (resolve: (v: unknown) => void) => {
      const data = apply();
      resolve({ data, error: null, count: data.length });
    },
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
  getUserById: async (id: string) => {
    adminCalls.push({ op: 'getUserById', args: [id] });
    const user = Object.values(USERS).find((u) => u.id === id);
    return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'User not found' } };
  },
  deleteUser: async (...args: unknown[]) => {
    adminCalls.push({ op: 'deleteUser', args });
    return { data: {}, error: null };
  },
};

// Veritabanındaki pgcrypto fonksiyonlarının taklidi: hash "$2a$<normalize>"
// olur, doğrulama aynı normalizasyonla karşılaştırır.
const normalize = (answer: string) => answer.trim().toLowerCase();
async function rpc(fn: string, args: Record<string, string>) {
  rpcCalls.push({ fn, args });
  if (fn === 'hash_security_answer') return { data: `$2a$${normalize(args.p_answer)}`, error: null };
  if (fn === 'verify_security_answer') {
    const profile = (tables.profiles ?? []).find(
      (p) => p.username === args.p_username.toLowerCase() && p.security_answer_hash === `$2a$${normalize(args.p_answer)}`,
    );
    return { data: profile?.id ?? null, error: null };
  }
  const handler = rpcHandlers[fn];
  if (handler) return { data: handler(args), error: null };
  return { data: null, error: { message: `bilinmeyen fonksiyon ${fn}` } };
}

export const client = {
  from: (t: string) => query(t),
  rpc,
  auth: {
    getUser: async (token: string) => ({ data: { user: USERS[token] ?? null }, error: null }),
    admin,
  },
};

const rl = { limit: async () => ({ success: true }) } as unknown as RateLimit;
export const env: Env = {
  SUPABASE_URL: 'https://example.supabase.co',
  WEB_ORIGIN: 'https://struvamap.com',
  SUPABASE_SERVICE_ROLE_KEY: 'test',
  ADMIN_EMAILS: 'admin@example.com',
  RL_3: rl,
  RL_5: rl,
  RL_10: rl,
  RL_30: rl,
};

export const ctx = {
  waitUntil: (p: Promise<unknown>) => waitUntil.push(p),
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

export function resetFakeDb(): void {
  writes.length = 0;
  adminCalls.length = 0;
  rpcCalls.length = 0;
  waitUntil.length = 0;
  insertErrors.length = 0;
  for (const key of Object.keys(rpcHandlers)) delete rpcHandlers[key];
  for (const key of Object.keys(tables)) delete tables[key];
}

type App = { request: (path: string, init: RequestInit, env: Env, ctx: ExecutionContext) => Response | Promise<Response> };

// Uygulamaya JSON gövdeli ve isteğe bağlı oturumlu bir istek gönderir.
export function caller(createApp: () => App) {
  return (path: string, init: { method?: string; body?: unknown; token?: string } = {}) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    return createApp().request(
      path,
      { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) },
      env,
      ctx,
    );
  };
}
