import { beforeEach, describe, expect, it, vi } from 'vitest';
import { daysAgoDateString, todayDateString } from '../src/services/pulse-date';
import { client, env, resetFakeDb, tables, type Row } from './fake-db';

// Saatlik cron: hangi saatte hangi işin çalıştığı ve işlerin toplu sorgu,
// bildirim sınırı ve "gönderildi" işaretleriyle davranışı.

const sent: { token: string; kind: string; body: string; checkinId?: string }[] = [];
vi.mock('../src/services/push', () => ({
  sendPulseReady: async (
    _env: unknown,
    token: string,
    _pairId: string,
    kind: string,
    _title: string,
    body: string,
    extra: { checkinId?: string } = {},
  ) => {
    sent.push({ token, kind, body, checkinId: extra.checkinId });
    return true;
  },
}));

const { jobsAt, runEveningJob, runMorningJob, runWeeklySummaryJob, MAX_PUSHES_PER_RUN } = await import(
  '../src/services/pulse-cron'
);
// Sahte istemci gerçek SupabaseClient tipini taşımıyor.
const db = client as never;

function pair(id: string, a: string, b: string | null): Row {
  return { id, test_id: 'romantic', user_id_a: a, user_id_b: b, status: 'active', invite_code: id };
}

beforeEach(() => {
  resetFakeDb();
  sent.length = 0;
  tables.pulse_pairs = [pair('p1', 'u-a', 'u-b'), pair('bekleyen', 'u-c', null)];
  tables.user_push_tokens = [
    { user_id: 'u-a', fcm_token: 'fcm-a' },
    { user_id: 'u-b', fcm_token: 'fcm-b' },
  ];
});

describe('cron zamanlaması', () => {
  it('işler İstanbul saatine göre seçilir', () => {
    // İstanbul UTC+3.
    expect(jobsAt(new Date('2026-12-14T08:00:00Z'))).toEqual(['morning']);
    expect(jobsAt(new Date('2026-12-14T16:00:00Z'))).toEqual(['evening']);
    expect(jobsAt(new Date('2026-12-13T17:00:00Z'))).toEqual(['weekly']); // Pazar 20:00
    expect(jobsAt(new Date('2026-12-14T17:00:00Z'))).toEqual([]); // Pazartesi 20:00
    expect(jobsAt(new Date('2026-12-14T00:00:00Z'))).toEqual(['purge']);
    expect(jobsAt(new Date('2026-12-14T09:00:00Z'))).toEqual([]);
  });
});

describe('sabah', () => {
  it('bugünün satırını açar, iki tarafa soruyu gönderir ve ikinci çalıştırmada tekrar göndermez', async () => {
    await runMorningJob(env, db);
    expect(tables.pulse_checkins).toHaveLength(1);
    const row = tables.pulse_checkins[0];
    expect(row).toMatchObject({ pair_id: 'p1', checkin_date: todayDateString() });
    expect(row.morning_push_sent_at).toBeTruthy();
    expect(sent.map((s) => [s.token, s.kind, s.checkinId])).toEqual([
      ['fcm-a', 'morning', row.id],
      ['fcm-b', 'morning', row.id],
    ]);
    expect(sent[0].body).toMatch(/^Bugün/);

    await runMorningJob(env, db);
    expect(sent).toHaveLength(2);
    expect(tables.pulse_checkins).toHaveLength(1);
  });

  it('istek sınırı dolunca kalan eşleşmeler gönderilmiş sayılmaz', async () => {
    const pairCount = MAX_PUSHES_PER_RUN / 2 + 5;
    tables.pulse_pairs = Array.from({ length: pairCount }, (_, i) => pair(`p${i}`, `a${i}`, `b${i}`));
    tables.user_push_tokens = tables.pulse_pairs.flatMap((p) => [
      { user_id: p.user_id_a, fcm_token: `t-${p.user_id_a}` },
      { user_id: p.user_id_b, fcm_token: `t-${p.user_id_b}` },
    ]);
    await runMorningJob(env, db);
    expect(sent).toHaveLength(MAX_PUSHES_PER_RUN);
    expect(tables.pulse_checkins.filter((r) => r.morning_push_sent_at)).toHaveLength(MAX_PUSHES_PER_RUN / 2);
  });
});

describe('akşam', () => {
  it('yalnızca cevaplamamış ve hatırlatılmamış tarafa gider', async () => {
    tables.pulse_checkins = [
      {
        id: 'ck-1',
        pair_id: 'p1',
        checkin_date: todayDateString(),
        question_key: 'romantic-1',
        answer_a: 3,
        answer_b: null,
        evening_notified_b_at: null,
      },
    ];
    await runEveningJob(env, db);
    expect(sent).toEqual([
      { token: 'fcm-b', kind: 'partner_answered', body: 'Partnerin yanıtladı, sıra sende: Bugün emek dengesi nasıldı?', checkinId: 'ck-1' },
    ]);
    expect(tables.pulse_checkins[0].evening_notified_b_at).toBeTruthy();
    expect(tables.pulse_checkins[0].evening_notified_a_at).toBeUndefined();

    await runEveningJob(env, db);
    expect(sent).toHaveLength(1);
  });
});

describe('haftalık özet', () => {
  it('cevabı olan tarafa özet gider, hiç cevabı olmayan hafta atlanır', async () => {
    tables.pulse_pairs.push(pair('sessiz', 'u-a', 'u-b'));
    tables.pulse_checkins = [
      { id: 'w1', pair_id: 'p1', checkin_date: daysAgoDateString(1), question_key: 'romantic-1', answer_a: 4, answer_b: 5 },
      { id: 'w2', pair_id: 'p1', checkin_date: daysAgoDateString(2), question_key: 'romantic-2', answer_a: 3, answer_b: null },
      { id: 'eski', pair_id: 'sessiz', checkin_date: daysAgoDateString(10), question_key: 'romantic-1', answer_a: 1, answer_b: 1 },
    ];
    await runWeeklySummaryJob(env, db);
    expect(sent.map((s) => [s.token, s.kind, s.body])).toEqual([
      ['fcm-a', 'weekly_summary', 'Bu hafta 1 gün birlikte cevapladınız. Haftanın özetine göz at.'],
      ['fcm-b', 'weekly_summary', 'Bu hafta 1 gün birlikte cevapladınız. Haftanın özetine göz at.'],
    ]);
  });
});
