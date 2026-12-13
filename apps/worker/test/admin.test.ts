import { beforeEach, describe, expect, it, vi } from 'vitest';
import { daysAgoDateString } from '../src/services/pulse-date';
import { caller, resetFakeDb, rpcHandlers, tables, type Row } from './fake-db';

// Faz 5: admin uçları. SQL fonksiyonları (admin_*) testte taklit edilir;
// burada Worker'ın parametreleri doğru geçirmesi ve cevabı Nest'teki biçime
// çevirmesi sınanır.

vi.mock('../src/lib/supabase', async () => {
  const { client } = await import('./fake-db');
  return { supabase: () => client };
});

const { createApp } = await import('../src/app');
const call = caller(createApp);
const admin = (path: string, init: { method?: string; body?: unknown } = {}) => call(path, { ...init, token: 'token-admin' });

let lastArgs: Record<string, unknown> = {};

beforeEach(() => {
  resetFakeDb();
  lastArgs = {};
  tables.tests = [
    { id: 'romantic', definition: { id: 'romantic', name: 'Romantik' } },
    { id: 'work', definition: { id: 'work', name: 'İş', visible: false } },
  ];
});

describe('admin yetkisi', () => {
  it('oturumsuz 401, admin olmayan hesap 401', async () => {
    expect(await (await call('/admin/results/by-test')).json()).toMatchObject({ message: 'Yetkilendirme başlığı eksik.' });
    const other = await call('/admin/results/by-test', { token: 'token-ayse' });
    expect(await other.json()).toMatchObject({ statusCode: 401, message: 'Bu hesabın admin yetkisi yok.' });
  });

  it('olmayan admin yolu 404', async () => {
    expect((await call('/admin/yok')).status).toBe(404);
  });
});

describe('istatistikler', () => {
  it('olay özeti bilinen bütün adları sırayla ve sıfırla doldurur', async () => {
    rpcHandlers.admin_event_stats = (args) => {
      lastArgs = args;
      return [{ event_name: 'result_view', event_count: 7, session_count: 3 }];
    };
    const res = await admin('/admin/events/summary?platform=android&from=2026-12-01');
    const body = (await res.json()) as { name: string; count: number }[];
    expect(body.find((e) => e.name === 'result_view')).toEqual({ name: 'result_view', count: 7 });
    expect(body.every((e) => e.name === 'result_view' || e.count === 0)).toBe(true);
    expect(lastArgs).toEqual({ p_from: '2026-12-01', p_to: null, p_platform: 'android' });

    const funnel = (await (await admin('/admin/events/funnel')).json()) as Row[];
    expect(funnel.find((e) => e.name === 'result_view')).toEqual({ name: 'result_view', count: 7, sessions: 3 });
  });

  it('takvimde olmayan tarih ve bilinmeyen olay adı reddedilir', async () => {
    const bad = await admin('/admin/events/summary?from=2026-04-31');
    expect(await bad.json()).toMatchObject({ message: ['from must be a valid ISO 8601 date string'] });
    const trend = await admin('/admin/events/trend');
    expect(((await trend.json()) as { message: string[] }).message[1]).toBe('name must be a string');
  });

  it('günlük toplam kaynağı ve ada göre süzme SQL fonksiyonuna geçer', async () => {
    rpcHandlers.admin_daily_counts = (args) => {
      lastArgs = args;
      return [{ day: '2026-12-01', day_count: 4 }];
    };
    const res = await admin('/admin/events/trend?name=result_view');
    expect(await res.json()).toEqual([{ date: '2026-12-01', count: 4 }]);
    expect(lastArgs).toMatchObject({ p_source: 'events', p_name: 'result_view' });

    await admin('/admin/comparisons/daily-total?to=2026-12-10');
    expect(lastArgs).toEqual({ p_source: 'comparisons', p_from: null, p_to: '2026-12-10', p_name: null, p_platform: null });
  });

  it('test başına sonuç sayısı gizli testleri de sıfırla içerir', async () => {
    rpcHandlers.admin_results_by_test = () => [{ test_id: 'romantic', result_count: 12 }];
    expect(await (await admin('/admin/results/by-test')).json()).toEqual([
      { testId: 'romantic', count: 12 },
      { testId: 'work', count: 0 },
    ]);
  });

  it('mobil özeti son 7 günü doldurur ve tahmin isabetini hesaplar', async () => {
    rpcHandlers.admin_mobile_summary = (args) => {
      lastArgs = args;
      return {
        // jsonb sırası: anahtarlar uzunluğa göre dizilir.
        users: { total: 5, guests: 2, newInRange: 1, registered: 3, newGuestsInRange: 0 },
        activeSessions: { last7Days: 2, last30Days: 4 },
        pairs: { activePairs: 1, pendingPairs: 0, endedPairs: 1, endedInRange: 0 },
        checkins: { checkinDays: 3, anyAnsweredDays: 2, bothAnsweredDays: 1 },
        answerSources: { app: 2 },
        usersWithToken: 3,
        pushDays: [{ date: daysAgoDateString(1), morningPairs: 1, eveningPeople: 2 }],
        relationships: { total: 2, users: 1, archived: 1 },
        linkedResults: 3,
        claimsCreated: 1,
        claimsRedeemed: 1,
        predictions: [
          { prediction: { emek: 50 }, own: { emek: 50 }, actual: { emek: 50 } },
          { prediction: { emek: 50 }, own: { emek: 50 }, actual: null },
        ],
      };
    };
    const body = (await (await admin('/admin/mobile?from=2026-12-01T00:00:00Z')).json()) as Record<string, any>;
    expect(lastArgs).toMatchObject({ p_from: '2026-12-01T00:00:00Z', p_checkin_from: '2026-12-01', p_checkin_to: null });
    expect(body.pulse).toEqual({
      activePairs: 1,
      pendingPairs: 0,
      endedPairs: 1,
      endedInRange: 0,
      checkinDays: 3,
      anyAnsweredDays: 2,
      bothAnsweredDays: 1,
      answerSources: { app: 2 },
    });
    expect(body.push.days).toHaveLength(7);
    expect(body.push.days[0]).toEqual({ date: daysAgoDateString(0), morningPairs: 0, eveningPeople: 0 });
    expect(body.push.days[1]).toEqual({ date: daysAgoDateString(1), morningPairs: 1, eveningPeople: 2 });
    expect(body.features.relationships).toEqual({ total: 2, archived: 1, users: 1, linkedResults: 3 });
    expect(Object.keys(body.users)).toEqual(['total', 'guests', 'registered', 'newInRange', 'newGuestsInRange']);
    expect(Object.keys(body.features.relationships)).toEqual(['total', 'archived', 'users', 'linkedResults']);
    expect(body.features.predictions.total).toBe(2);
    expect(body.features.predictions.evaluated).toBe(1);
    expect(body.features.claims).toEqual({ createdInRange: 1, redeemedInRange: 1 });
  });

  it('sayfalı sonuç listesi varsayılan sayfa boyutunu ve sınırları uygular', async () => {
    tables.results = [{ id: 'r1', test_id: 'romantic' }];
    expect(await (await admin('/admin/results')).json()).toEqual({ rows: [{ id: 'r1', test_id: 'romantic' }], total: 1 });
    const bad = await admin('/admin/results?pageSize=500&page=0');
    expect(((await bad.json()) as { message: string[] }).message.sort()).toEqual([
      'page must not be less than 1',
      'pageSize must not be greater than 100',
    ]);
  });
});

describe('kullanıcılar', () => {
  it('arama metni kırpılıp küçük harfe çevrilir, satır alanları Nest sırasında döner', async () => {
    rpcHandlers.admin_users = (args) => {
      lastArgs = args;
      return {
        total: 1,
        rows: [
          {
            hasPushToken: true,
            id: 'user-ayse',
            pulse: 'active',
            guest: false,
            username: 'ayse',
            createdAt: '2026-09-22T17:05:25.955018Z',
            lastSignInAt: null,
            resultCount: 2,
            relationshipCount: 1,
          },
        ],
      };
    };
    const res = await admin('/admin/users?q=%20AYS%20&page=2&pageSize=10&sort=oldest');
    expect(lastArgs).toEqual({ p_q: 'ays', p_type: null, p_sort: 'oldest', p_limit: 10, p_offset: 10 });
    const body = (await res.json()) as { rows: Row[]; total: number };
    expect(Object.keys(body.rows[0])).toEqual([
      'id',
      'username',
      'guest',
      'createdAt',
      'lastSignInAt',
      'resultCount',
      'pulse',
      'relationshipCount',
      'hasPushToken',
    ]);
  });

  it('kullanıcı detayı geçersiz kimliği reddeder, olmayan kullanıcı 404', async () => {
    const bad = await admin('/admin/users/bozuk');
    expect(await bad.json()).toEqual({ message: 'Validation failed (uuid is expected)', error: 'Bad Request', statusCode: 400 });
    const missing = await admin('/admin/users/7c9e6679-7425-40de-944b-e07fc1f90ae7');
    expect(await missing.json()).toMatchObject({ statusCode: 404, message: 'Kullanıcı bulunamadı.' });
  });
});

describe('veri talepleri ve mesajlar', () => {
  it('bağlantıdaki kimlikten oturum bulunur ve oturumun verisi silinir', async () => {
    const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    tables.results = [{ id, test_id: 'romantic', session_id: 's1', user_id: null, created_at: '2026-12-01' }];
    tables.comparisons = [{ id: 'c1', result_id_a: id, result_id_b: 'baska' }];
    tables.events = [{ id: 'e1', session_id: 's1' }];

    const lookup = await admin(`/admin/data/lookup?q=${encodeURIComponent(`https://struvamap.com/result/${id.toUpperCase()}`)}`);
    expect(await lookup.json()).toEqual({
      matchedAs: 'result',
      sessions: [
        {
          sessionId: 's1',
          results: [{ id, testId: 'romantic', createdAt: '2026-12-01', linkedToAccount: false }],
          comparisonCount: 1,
          eventCount: 1,
        },
      ],
    });

    const removed = await admin('/admin/data/sessions/s1', { method: 'DELETE' });
    expect(await removed.json()).toEqual({ comparisons: 1, results: 1, events: 1 });
    expect(tables.results).toHaveLength(0);
  });

  it('kimliksiz bağlantı 400', async () => {
    const res = await admin('/admin/data/lookup?q=merhaba');
    expect(await res.json()).toMatchObject({ message: 'Bağlantıda geçerli bir kimlik bulunamadı.' });
  });

  it('mesaj listesi varsayılan olarak açık mesajları gösterir, mesaj ele alındı işaretlenir', async () => {
    const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    tables.contact_messages = [
      { id, message: 'açık', handled_at: null },
      { id: 'eski', message: 'kapalı', handled_at: '2026-12-01' },
    ];
    expect(await (await admin('/admin/contact')).json()).toMatchObject({ total: 1, rows: [{ message: 'açık' }] });
    const handled = await admin(`/admin/contact/${id}`, { method: 'PATCH', body: { handled: true } });
    expect(((await handled.json()) as Row).handled_at).toBeTruthy();
  });

  it('test tanımı güncellemesi gövdede definition nesnesi ister', async () => {
    const res = await admin('/admin/tests/romantic', { method: 'PUT', body: {} });
    expect(await res.json()).toMatchObject({ message: ['definition must be an object'] });
  });
});
