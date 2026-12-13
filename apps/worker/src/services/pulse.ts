import type { SupabaseClient } from '@supabase/supabase-js';
import {
  findPulseQuestionById,
  pickPulseQuestion,
  summarizePulseWeek,
  type PulseHistoryEntry,
  type PulseWeekSummary,
} from '@struva/shared';
import type { Env } from '../env';
import { internal, notFound } from '../lib/http';
import { getUserDeviceToken } from './devices';
import { assertMember, findPair, type PulsePairRow } from './pairs';
import { daysAgoDateString, todayDateString } from './pulse-date';
import { sendPulseReady } from './push';

// apps/api/src/pulse/pulse.service.ts'in karşılığı: eşleşmiş iki kullanıcının
// günlük tek soruluk check-in'i.

export interface PulseCheckinRow {
  id: string;
  pair_id: string;
  checkin_date: string;
  question_key: string;
  answer_a: number | null;
  answer_b: number | null;
  answered_a_at: string | null;
  answered_b_at: string | null;
  morning_push_sent_at: string | null;
  evening_notified_a_at: string | null;
  evening_notified_b_at: string | null;
}

export interface PulseToday {
  id: string;
  pairId: string;
  questionText: string;
  myAnswer: number | null;
  partnerAnswered: boolean;
  partnerAnswer: number | null;
}

export interface PulseHistory {
  pairId: string;
  // Tarih artan sırada, yalnızca satırı olan günler; boş günleri istemci doldurur.
  days: { date: string; questionText: string; myAnswer: number | null; partnerAnswer: number | null }[];
  // Bugün dahil son 7 gün.
  week: PulseWeekSummary;
}

export const DEFAULT_HISTORY_DAYS = 28;
const WEEK_DAYS = 7;
const FALLBACK_QUESTION = 'Bugün nasıl geçti?';

export async function getToday(db: SupabaseClient, userId: string, pairId: string): Promise<PulseToday> {
  const pair = await findPair(db, pairId);
  assertMember(pair, userId);
  return toToday(await findOrCreateToday(db, pair), pair, userId);
}

export async function getHistory(
  db: SupabaseClient,
  userId: string,
  pairId: string,
  days = DEFAULT_HISTORY_DAYS,
): Promise<PulseHistory> {
  const pair = await findPair(db, pairId);
  assertMember(pair, userId);
  const entries = await findEntries(db, pair, userId, days);
  const weekStart = daysAgoDateString(WEEK_DAYS - 1);
  return {
    pairId: pair.id,
    days: entries.map((e) => ({
      date: e.date,
      questionText: findPulseQuestionById(pair.test_id, e.questionKey)?.text ?? FALLBACK_QUESTION,
      myAnswer: e.myAnswer,
      partnerAnswer: e.partnerAnswer,
    })),
    week: summarizePulseWeek(
      pair.test_id,
      entries.filter((e) => e.date >= weekStart),
    ),
  };
}

// Haftalık özet bildirimi de (Faz 4 cron) aynı sorguyu kullanır; satırlar
// kullanıcının bakış açısına (A/B yerine ben/partner) çevrilir.
export async function findEntries(
  db: SupabaseClient,
  pair: PulsePairRow,
  userId: string,
  days: number,
): Promise<PulseHistoryEntry[]> {
  const { data, error } = await db
    .from('pulse_checkins')
    .select()
    .eq('pair_id', pair.id)
    .gte('checkin_date', daysAgoDateString(days - 1))
    .order('checkin_date', { ascending: true });
  if (error) throw internal(error.message);
  return toEntries((data ?? []) as PulseCheckinRow[], pair, userId);
}

export function toEntries(rows: PulseCheckinRow[], pair: PulsePairRow, userId: string): PulseHistoryEntry[] {
  const isA = pair.user_id_a === userId;
  return rows.map((row) => ({
    date: row.checkin_date,
    questionKey: row.question_key,
    myAnswer: (isA ? row.answer_a : row.answer_b) ?? null,
    partnerAnswer: (isA ? row.answer_b : row.answer_a) ?? null,
  }));
}

// Cevabı yazar. Partner henüz cevaplamadıysa ona gidecek bildirim ayrı bir
// iş olarak döner; çağıran onu cevabı bekletmeden arka planda çalıştırır.
export async function submitAnswer(
  env: Env,
  db: SupabaseClient,
  userId: string,
  checkinId: string,
  answer: number,
): Promise<{ today: PulseToday; notify: () => Promise<void> }> {
  const { data, error } = await db.from('pulse_checkins').select().eq('id', checkinId).maybeSingle();
  if (error) throw internal(error.message);
  if (!data) throw notFound('Check-in bulunamadı.');

  const row = data as PulseCheckinRow;
  const pair = await findPair(db, row.pair_id);
  assertMember(pair, userId);
  const isA = pair.user_id_a === userId;
  const now = new Date().toISOString();
  const update = isA ? { answer_a: answer, answered_a_at: now } : { answer_b: answer, answered_b_at: now };

  const { data: updated, error: updateError } = await db
    .from('pulse_checkins')
    .update(update)
    .eq('id', checkinId)
    .select()
    .single();
  if (updateError) throw internal(updateError.message);
  const updatedRow = updated as PulseCheckinRow;

  return {
    today: toToday(updatedRow, pair, userId),
    // En iyi çaba: anlık bildirim gitmese de akşam cron'u yakalar.
    notify: () =>
      notifyPartnerIfUnanswered(env, db, pair, updatedRow, isA).catch((err: unknown) =>
        console.warn(`Nabız bildirimi gönderilemedi: ${(err as Error).message}`),
      ),
  };
}

async function notifyPartnerIfUnanswered(
  env: Env,
  db: SupabaseClient,
  pair: PulsePairRow,
  row: PulseCheckinRow,
  answeredByA: boolean,
): Promise<void> {
  if (!pair.user_id_b) return;
  const partnerAnswered = answeredByA ? row.answer_b != null : row.answer_a != null;
  if (partnerAnswered) return;

  const partnerId = answeredByA ? pair.user_id_b : pair.user_id_a;
  const notifiedField = answeredByA ? 'evening_notified_b_at' : 'evening_notified_a_at';
  if (row[notifiedField]) return;

  const token = await getUserDeviceToken(db, partnerId);
  if (!token) return;

  const question = findPulseQuestionById(pair.test_id, row.question_key);
  await sendPulseReady(
    env,
    token,
    pair.id,
    'partner_answered',
    'Partnerin yanıtladı',
    question?.text ?? 'Bugünkü nabız sorusuna sen de bakabilirsin.',
    { checkinId: row.id },
  );
  await db
    .from('pulse_checkins')
    .update({ [notifiedField]: new Date().toISOString() })
    .eq('id', row.id);
}

export async function findOrCreateToday(db: SupabaseClient, pair: PulsePairRow): Promise<PulseCheckinRow> {
  const today = todayDateString();
  const { data: existing, error } = await db
    .from('pulse_checkins')
    .select()
    .eq('pair_id', pair.id)
    .eq('checkin_date', today)
    .maybeSingle();
  if (error) throw internal(error.message);
  if (existing) return existing as PulseCheckinRow;

  // Normalde sabah cron'u satırı açar; bu, cron çalışmadıysa ya da eşleşme yeniyse.
  const question = pickPulseQuestion(pair.test_id, new Date(today));
  const { data: created, error: insertError } = await db
    .from('pulse_checkins')
    .insert({ pair_id: pair.id, checkin_date: today, question_key: question?.id ?? 'default' })
    .select()
    .single();
  if (insertError) {
    // İki istek aynı anda açmaya çalıştıysa (pair_id, checkin_date) unique
    // index'i ikincisini reddeder; var olan satır alınır.
    const { data: raceExisting } = await db
      .from('pulse_checkins')
      .select()
      .eq('pair_id', pair.id)
      .eq('checkin_date', today)
      .maybeSingle();
    if (raceExisting) return raceExisting as PulseCheckinRow;
    throw internal(insertError.message);
  }
  return created as PulseCheckinRow;
}

function toToday(row: PulseCheckinRow, pair: PulsePairRow, userId: string): PulseToday {
  const isA = pair.user_id_a === userId;
  const myAnswer = isA ? row.answer_a : row.answer_b;
  const partnerAnswer = isA ? row.answer_b : row.answer_a;
  return {
    id: row.id,
    pairId: pair.id,
    questionText: findPulseQuestionById(pair.test_id, row.question_key)?.text ?? FALLBACK_QUESTION,
    myAnswer: myAnswer ?? null,
    partnerAnswered: partnerAnswer != null,
    partnerAnswer: partnerAnswer ?? null,
  };
}
