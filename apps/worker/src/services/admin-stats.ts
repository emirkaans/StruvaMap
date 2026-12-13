import type { SupabaseClient } from '@supabase/supabase-js';
import { evaluatePrediction } from '@struva/shared';
import { internal } from '../lib/http';
import { EVENT_NAMES, type Platform } from './events';
import { daysAgoDateString } from './pulse-date';
import { listTests } from './tests';

// Admin panelinin istatistik uçları. Nest bu sayımları bütün satırları sayfa
// sayfa çekip kendisi yapıyordu; ücretsiz Workers planında istek başına 10 ms
// işlemci ve 50 dış istek sınırı olduğu için sayımlar Supabase'deki SQL
// fonksiyonlarında yapılır (bkz. supabase/schema.sql, admin_*). Cevap
// biçimleri Nest'tekiyle aynı.

export interface EventFilter {
  from?: string;
  to?: string;
  platform?: Platform;
}

export interface DailyCount {
  date: string;
  count: number;
}

async function eventStats(db: SupabaseClient, filter: EventFilter) {
  const { data, error } = await db.rpc('admin_event_stats', {
    p_from: filter.from ?? null,
    p_to: filter.to ?? null,
    p_platform: filter.platform ?? null,
  });
  if (error) throw internal(error.message);
  return new Map(
    ((data ?? []) as { event_name: string; event_count: number; session_count: number }[]).map((r) => [r.event_name, r]),
  );
}

// Bilinen bütün olay adları için sayaç; hiç olmayanlar 0.
export async function eventsSummary(db: SupabaseClient, filter: EventFilter) {
  const stats = await eventStats(db, filter);
  return EVENT_NAMES.map((name) => ({ name, count: Number(stats.get(name)?.event_count ?? 0) }));
}

// Sabit sıralı huni: oranlar oturum sayısıyla hesaplanır, aynı kişi bir
// sayfayı beş kez açınca beş kez sayılmasın.
export async function eventsFunnel(db: SupabaseClient, filter: EventFilter) {
  const stats = await eventStats(db, filter);
  return EVENT_NAMES.map((name) => ({
    name,
    count: Number(stats.get(name)?.event_count ?? 0),
    sessions: Number(stats.get(name)?.session_count ?? 0),
  }));
}

export async function dailyCounts(
  db: SupabaseClient,
  source: 'events' | 'results' | 'comparisons',
  filter: EventFilter & { name?: string },
): Promise<DailyCount[]> {
  const { data, error } = await db.rpc('admin_daily_counts', {
    p_source: source,
    p_from: filter.from ?? null,
    p_to: filter.to ?? null,
    p_name: filter.name ?? null,
    p_platform: filter.platform ?? null,
  });
  if (error) throw internal(error.message);
  return ((data ?? []) as { day: string; day_count: number }[]).map((r) => ({ date: r.day, count: Number(r.day_count) }));
}

// Gizli testler dahil her test için sonuç sayısı, testler sabit sırada.
export async function resultsByTest(db: SupabaseClient) {
  const [tests, { data, error }] = await Promise.all([listTests(db, true), db.rpc('admin_results_by_test')]);
  if (error) throw internal(error.message);
  const counts = new Map(((data ?? []) as { test_id: string; result_count: number }[]).map((r) => [r.test_id, r]));
  return tests.map((test) => ({ testId: test.id, count: Number(counts.get(test.id)?.result_count ?? 0) }));
}

export interface ListQuery {
  page: number;
  pageSize: number;
  testId?: string;
  from?: string;
  to?: string;
}

// Sonuç ya da kıyaslama listesi, en yeni önce, toplam sayıyla.
export async function listPaginated(db: SupabaseClient, table: 'results' | 'comparisons', params: ListQuery) {
  const offset = (params.page - 1) * params.pageSize;
  let query = db
    .from(table)
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(offset, offset + params.pageSize - 1);
  if (params.testId) query = query.eq('test_id', params.testId);
  if (params.from) query = query.gte('created_at', params.from);
  if (params.to) query = query.lte('created_at', params.to);
  const { data, count, error } = await query;
  if (error) throw internal(error.message);
  return { rows: data ?? [], total: count ?? 0 };
}

interface MobileSummaryRaw {
  users: { total: number; guests: number; registered: number; newInRange: number; newGuestsInRange: number };
  activeSessions: { last7Days: number; last30Days: number };
  pairs: { activePairs: number; pendingPairs: number; endedPairs: number; endedInRange: number };
  checkins: { checkinDays: number; anyAnsweredDays: number; bothAnsweredDays: number };
  answerSources: Record<string, number>;
  usersWithToken: number;
  pushDays: { date: string; morningPairs: number; eveningPeople: number }[];
  relationships: { total: number; archived: number; users: number };
  linkedResults: number;
  claimsCreated: number;
  claimsRedeemed: number;
  predictions: {
    prediction: Record<string, number>;
    own: Record<string, number> | null;
    actual: Record<string, number> | null;
  }[];
}

const PUSH_DAYS = 7;

// Admin "Mobil" sayfası. Tarih aralığı verilmezse tüm zaman.
export async function mobileSummary(db: SupabaseClient, from?: string, to?: string) {
  const { data, error } = await db.rpc('admin_mobile_summary', {
    p_from: from ?? null,
    p_to: to ?? null,
    p_checkin_from: from?.slice(0, 10) ?? null,
    p_checkin_to: to?.slice(0, 10) ?? null,
  });
  if (error) throw internal(error.message);
  const raw = data as MobileSummaryRaw;

  // Tahmin isabeti kıyaslama ekranındakiyle aynı hesap: tahmin edenin kendi
  // skoru ve karşı tarafın gerçek skoru. Kıyaslaması olmayan tahmin değerlendirilmez.
  const accuracies = raw.predictions.flatMap((p) => {
    if (!p.own || !p.actual) return [];
    const summary = evaluatePrediction(p.own, p.prediction, p.actual);
    return summary ? [summary.accuracy] : [];
  });

  const pushByDate = new Map(raw.pushDays.map((d) => [d.date, d]));
  // jsonb anahtar sırasını korumadığı için nesneler Nest'teki alan sırasıyla yeniden kurulur.
  const { users, activeSessions, relationships } = raw;
  return {
    users: {
      total: users.total,
      guests: users.guests,
      registered: users.registered,
      newInRange: users.newInRange,
      newGuestsInRange: users.newGuestsInRange,
    },
    activeSessions: { last7Days: activeSessions.last7Days, last30Days: activeSessions.last30Days },
    pulse: {
      activePairs: raw.pairs.activePairs,
      pendingPairs: raw.pairs.pendingPairs,
      endedPairs: raw.pairs.endedPairs,
      endedInRange: raw.pairs.endedInRange,
      checkinDays: raw.checkins.checkinDays,
      anyAnsweredDays: raw.checkins.anyAnsweredDays,
      bothAnsweredDays: raw.checkins.bothAnsweredDays,
      answerSources: raw.answerSources,
    },
    push: {
      usersWithToken: raw.usersWithToken,
      // Son 7 gün, en yeni önce.
      days: Array.from({ length: PUSH_DAYS }, (_, i) => {
        const date = daysAgoDateString(i);
        const day = pushByDate.get(date);
        return { date, morningPairs: day?.morningPairs ?? 0, eveningPeople: day?.eveningPeople ?? 0 };
      }),
    },
    features: {
      relationships: {
        total: relationships.total,
        archived: relationships.archived,
        users: relationships.users,
        linkedResults: raw.linkedResults,
      },
      predictions: {
        total: raw.predictions.length,
        evaluated: accuracies.length,
        averageAccuracy: accuracies.length
          ? Math.round(accuracies.reduce((a, b) => a + b, 0) / accuracies.length)
          : null,
      },
      claims: { createdInRange: raw.claimsCreated, redeemedInRange: raw.claimsRedeemed },
    },
  };
}
