import { beforeEach, describe, expect, it, vi } from 'vitest';
import { daysAgoDateString, todayDateString } from '../src/services/pulse-date';
import { caller, insertErrors, resetFakeDb, tables, waitUntil, writes, type Row } from './fake-db';

// Faz 3 uçları: pairs, pulse ve relationships.

vi.mock('../src/lib/supabase', async () => {
  const { client } = await import('./fake-db');
  return { supabase: () => client };
});

const { createApp } = await import('../src/app');
const call = caller(createApp);

const score = (rsi: number, power: number) => ({ rsi, dimensions: { emek: 60, karar: 40 }, indices: { power } });

beforeEach(() => {
  resetFakeDb();
  tables.tests = [
    {
      id: 'romantic',
      definition: {
        id: 'romantic',
        name: 'Romantik',
        dimensions: { emek: { name: 'Emek' }, karar: { name: 'Karar' } },
        indices: { power: { name: 'Güç' } },
      },
    },
  ];
  tables.profiles = [
    { id: 'user-ayse', username: 'ayse' },
    { id: 'user-ali', username: 'ali' },
  ];
  tables.pulse_pairs = [
    {
      id: 'pair-1',
      test_id: 'romantic',
      user_id_a: 'user-ayse',
      user_id_b: 'user-ali',
      invite_code: 'ABC234',
      status: 'active',
      created_at: '2026-12-01T10:00:00Z',
      ended_by: null,
    },
    {
      id: 'pair-bekleyen',
      test_id: 'romantic',
      user_id_a: 'user-ali',
      user_id_b: null,
      invite_code: 'XYZ789',
      status: 'pending',
      created_at: '2026-12-02T10:00:00Z',
      ended_by: null,
    },
  ];
  tables.results = [
    { id: 'r1', user_id: 'user-ayse', test_id: 'romantic', score: score(70, 60), created_at: '2026-12-01', relationship_id: 'rel-1' },
    { id: 'r2', user_id: 'user-ayse', test_id: 'romantic', score: score(55, 80), created_at: '2026-12-05', relationship_id: 'rel-1' },
    { id: 'r3', user_id: 'user-ayse', test_id: 'romantic', score: score(50, 50), created_at: '2026-12-06', relationship_id: null },
    { id: 'r-ali', user_id: 'user-ali', test_id: 'romantic', score: score(65, 40), created_at: '2026-12-06', relationship_id: null },
  ];
  tables.relationships = [
    { id: 'rel-1', user_id: 'user-ayse', test_id: 'romantic', label: 'Deniz', created_at: '2026-11-01', archived_at: null },
  ];
});

describe('pulse tarihi', () => {
  it('gün İstanbul saatine göre döner', () => {
    // 21:30 UTC, İstanbul'da ertesi günün 00:30'u.
    expect(daysAgoDateString(0, new Date('2026-12-13T21:30:00Z'))).toBe('2026-12-14');
    expect(daysAgoDateString(6, new Date('2026-12-13T21:30:00Z'))).toBe('2026-12-08');
  });
});

describe('pairs', () => {
  it('davet kodu karışan karakterleri içermez; çakışmada yeniden denenir', async () => {
    insertErrors.push('23505');
    const res = await call('/pairs/invite', { method: 'POST', body: { testId: 'romantic' }, token: 'token-ayse' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { inviteCode: string; status: string; partnerUsername: null };
    expect(body.inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(body.partnerUsername).toBeNull();
  });

  it('nabız sorusu olmayan test türü için davet reddedilir', async () => {
    const res = await call('/pairs/invite', { method: 'POST', body: { testId: 'work' }, token: 'token-ayse' });
    expect(await res.json()).toMatchObject({ message: 'Bu test türü için henüz günlük nabız sorusu tanımlı değil.' });
  });

  it('davet küçük harfle de kabul edilir, kendi davetini kabul edemezsin', async () => {
    const own = await call('/pairs/accept', { method: 'POST', body: { inviteCode: 'xyz789' }, token: 'token-ali' });
    expect(await own.json()).toMatchObject({ message: 'Kendi davetini kabul edemezsin.' });

    const ok = await call('/pairs/accept', { method: 'POST', body: { inviteCode: 'xyz789' }, token: 'token-ayse' });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ id: 'pair-bekleyen', status: 'active', partnerUsername: 'ali' });
  });

  it('eşleşmeler karşı tarafın kullanıcı adıyla döner', async () => {
    const res = await call('/pairs/mine', { token: 'token-ali' });
    const body = (await res.json()) as { id: string; partnerUsername: string | null }[];
    expect(body.map((p) => [p.id, p.partnerUsername])).toEqual([
      ['pair-1', 'ayse'],
      ['pair-bekleyen', null],
    ]);
  });

  it('eşleşmeyi yalnızca üyeleri sonlandırabilir, sonlandırma boş gövde döner', async () => {
    expect((await call('/pairs/pair-1', { method: 'DELETE', token: 'token-can' })).status).toBe(403);
    const ok = await call('/pairs/pair-1', { method: 'DELETE', token: 'token-ali' });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('');
    expect(tables.pulse_pairs[0]).toMatchObject({ status: 'ended', ended_by: 'user-ali' });
    const again = await call('/pairs/pair-1', { method: 'DELETE', token: 'token-ali' });
    expect(await again.json()).toMatchObject({ message: 'Bu eşleşme zaten aktif değil.' });
  });
});

describe('pulse', () => {
  it('bugünün satırı yoksa açılır ve soru metni döner', async () => {
    const res = await call('/pulse/today?pairId=pair-1', { token: 'token-ayse' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { questionText: string; myAnswer: null; partnerAnswered: boolean };
    expect(body.questionText).toMatch(/^Bugün/);
    expect(body).toMatchObject({ myAnswer: null, partnerAnswered: false });
    expect(writes).toEqual([
      expect.objectContaining({ table: 'pulse_checkins', op: 'insert', value: expect.objectContaining({ checkin_date: todayDateString() }) }),
    ]);
  });

  it('cevap kendi tarafına yazılır, partner bildirimi arka planda gider', async () => {
    tables.user_push_tokens = [{ user_id: 'user-ali', fcm_token: 'fcm-ali' }];
    tables.pulse_checkins = [
      { id: 'ck-1', pair_id: 'pair-1', checkin_date: todayDateString(), question_key: 'romantic-1', answer_a: null, answer_b: null },
    ];
    const res = await call('/pulse/answer', { method: 'POST', body: { checkinId: 'ck-1', answer: 4 }, token: 'token-ayse' });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ myAnswer: 4, partnerAnswered: false, questionText: 'Bugün emek dengesi nasıldı?' });
    expect(tables.pulse_checkins[0].answer_a).toBe(4);
    expect(waitUntil).toHaveLength(1);
    await Promise.all(waitUntil);
    expect(tables.pulse_checkins[0].evening_notified_b_at).toBeTruthy();
  });

  it('cevap 1-5 arası tam sayı olmalı', async () => {
    const res = await call('/pulse/answer', { method: 'POST', body: { checkinId: 'ck-1', answer: 6.5 }, token: 'token-ayse' });
    expect(((await res.json()) as { message: string[] }).message).toEqual([
      'answer must not be greater than 5',
      'answer must be an integer number',
    ]);
  });

  it('geçmiş kullanıcının bakış açısından döner ve days sınırı doğrulanır', async () => {
    tables.pulse_checkins = [
      { id: 'eski', pair_id: 'pair-1', checkin_date: daysAgoDateString(40), question_key: 'romantic-2', answer_a: 1, answer_b: 1 },
      { id: 'dun', pair_id: 'pair-1', checkin_date: daysAgoDateString(1), question_key: 'romantic-2', answer_a: 5, answer_b: 2 },
    ];
    const res = await call('/pulse/history?pairId=pair-1', { token: 'token-ali' });
    const body = (await res.json()) as { days: Row[] };
    expect(body.days).toEqual([
      { date: daysAgoDateString(1), questionText: 'Bugün kararları birlikte mi aldınız?', myAnswer: 2, partnerAnswer: 5 },
    ]);
    const bad = await call('/pulse/history?pairId=pair-1&days=3', { token: 'token-ali' });
    expect(await bad.json()).toMatchObject({ message: ['days must not be less than 7'] });
  });

  it('olmayan bir pulse yolu 401 değil 404 döner', async () => {
    expect((await call('/pulse/yok')).status).toBe(404);
  });
});

describe('relationships', () => {
  it('harita en yeni sonucu, önceki RSI yi ve bağsız sonuç sayısını verir', async () => {
    // Sahte sorgu sıralamayı uygulamadığı için "en yeni önce" sırası elle veriliyor.
    tables.results.reverse();
    const res = await call('/relationships/map', { token: 'token-ayse' });
    const body = (await res.json()) as { relationships: Row[]; unassignedCount: number };
    expect(body.unassignedCount).toBe(1);
    expect(body.relationships[0]).toMatchObject({
      id: 'rel-1',
      testName: 'Romantik',
      resultCount: 2,
      previousRsi: 70,
      latest: { resultId: 'r2', rsi: 55 },
    });
  });

  it('ilişki adı boşlukla geçilemez ve 40 karakteri aşamaz', async () => {
    const blank = await call('/relationships', { method: 'POST', body: { testId: 'romantic', label: '   ' }, token: 'token-ayse' });
    expect(await blank.json()).toMatchObject({ message: 'İlişki adı boş olamaz.' });
    const long = await call('/relationships', { method: 'POST', body: { testId: 'romantic', label: 'x'.repeat(41) }, token: 'token-ayse' });
    expect(await long.json()).toMatchObject({ message: ['label must be shorter than or equal to 40 characters'] });
  });

  it('başkasının ilişkisi 403, olmayan ilişki 404', async () => {
    expect((await call('/relationships/rel-1', { token: 'token-ali' })).status).toBe(403);
    expect((await call('/relationships/yok', { token: 'token-ayse' })).status).toBe(404);
  });

  it('sonuç başka test türündeki ilişkiye bağlanamaz, null bağı kaldırır', async () => {
    tables.relationships.push({ id: 'rel-is', user_id: 'user-ayse', test_id: 'work', label: 'Ofis', created_at: '2026-11-02' });
    const mismatch = await call('/relationships/assign', {
      method: 'POST',
      body: { resultId: 'r3', relationshipId: 'rel-is' },
      token: 'token-ayse',
    });
    expect(await mismatch.json()).toMatchObject({ message: 'Sonuç ile ilişki aynı test türünde olmalı.' });
    const unlink = await call('/relationships/assign', {
      method: 'POST',
      body: { resultId: 'r1', relationshipId: null },
      token: 'token-ayse',
    });
    expect(await unlink.json()).toEqual({ resultId: 'r1', relationshipId: null });
    expect(tables.results.find((r) => r.id === 'r1')?.relationship_id).toBeNull();
  });

  it('bekleyen eşleşme ilişkiye bağlanamaz, aktif olan bağlanır', async () => {
    tables.pulse_pairs[1].user_id_b = 'user-ayse';
    const pending = await call('/relationships/rel-1/pulse-pair', {
      method: 'PATCH',
      body: { pairId: 'pair-bekleyen' },
      token: 'token-ayse',
    });
    expect(await pending.json()).toMatchObject({ message: 'Eşleşme henüz kabul edilmedi.' });
    const ok = await call('/relationships/rel-1/pulse-pair', { method: 'PATCH', body: { pairId: 'pair-1' }, token: 'token-ayse' });
    expect(ok.status).toBe(200);
    expect(tables.relationships[0].pulse_pair_id).toBe('pair-1');
  });

  it('detay sonuçları, kıyaslamaları ve bağlanabilecek eşleşmeyi içerir', async () => {
    tables.comparisons = [{ id: 'c1', result_id_a: 'r2', result_id_b: 'r-ali', created_at: '2026-12-07' }];
    tables.relationship_notes = [{ id: 'n1', relationship_id: 'rel-1', user_id: 'user-ayse', body: 'Not', created_at: '2026-12-08' }];
    const res = await call('/relationships/rel-1', { token: 'token-ayse' });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      testName: 'Romantik',
      dimensionNames: { emek: 'Emek', karar: 'Karar' },
      linkablePairId: 'pair-1',
      pulse: null,
      comparisons: [{ comparisonId: 'c1', myRsi: 55, otherRsi: 65, gap: 10, predictionAccuracy: null }],
      notes: [{ id: 'n1', body: 'Not' }],
    });
    expect((body.results as Row[]).map((r) => r.resultId)).toEqual(['r1', 'r2']);
  });

  it('not kırpılarak eklenir; silme ve arşivleme', async () => {
    const note = await call('/relationships/rel-1/notes', { method: 'POST', body: { body: '  merhaba  ' }, token: 'token-ayse' });
    expect(note.status).toBe(201);
    expect(await note.json()).toMatchObject({ body: 'merhaba' });

    const archived = await call('/relationships/rel-1/archive', { method: 'PATCH', body: { archived: true }, token: 'token-ayse' });
    expect(((await archived.json()) as { archivedAt: string | null }).archivedAt).toBeTruthy();

    const removed = await call('/relationships/rel-1', { method: 'DELETE', token: 'token-ayse' });
    expect(removed.status).toBe(200);
    expect(await removed.text()).toBe('');
    expect(tables.relationships).toHaveLength(0);
  });
});
