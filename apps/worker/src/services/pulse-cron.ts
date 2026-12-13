import type { SupabaseClient } from '@supabase/supabase-js';
import { findPulseQuestionById, pickPulseQuestion, summarizePulseWeek } from '@struva/shared';
import type { Env } from '../env';
import { deleteEndedPairsBefore, findActivePairs, type PulsePairRow } from './pairs';
import { toEntries, type PulseCheckinRow } from './pulse';
import { APP_TIME_ZONE, daysAgoDateString, todayDateString } from './pulse-date';
import { sendPulseReady } from './push';

// apps/api/src/pulse/pulse-cron.service.ts'in karşılığı. Nest'teki dört ayrı
// zamanlama tek bir saatlik Cron Trigger'da birleşti (hesap başına 5 cron
// sınırından yalnızca biri kullanılsın); her saat başı İstanbul saatine
// bakılıp o saatin işi çalıştırılır:
//   11:00 sabah sorusu, 19:00 akşam hatırlatması,
//   Pazar 20:00 haftalık özet, 03:00 sonlanmış eşleşmelerin silinmesi.
//
// Ücretsiz planda bir çalıştırma en fazla 50 dış istek (Supabase ve FCM
// çağrıları) yapabilir. Bu yüzden veritabanı sorguları eşleşme başına değil
// toplu atılır ve bir çalıştırmadaki bildirim sayısı MAX_PUSHES_PER_RUN ile
// sınırlanır. Sınırı aşan bildirimler gönderilmez ve loglanır; sabah için bu
// kabaca 20 aktif eşleşme demek.

const ENDED_PAIR_RETENTION_DAYS = 30;
export const MAX_PUSHES_PER_RUN = 40;

const hourFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: APP_TIME_ZONE,
  hour: 'numeric',
  hourCycle: 'h23',
  weekday: 'short',
});

export function istanbulClock(at: Date): { hour: number; weekday: string } {
  const parts = hourFormat.formatToParts(at);
  return {
    hour: Number(parts.find((p) => p.type === 'hour')?.value),
    weekday: parts.find((p) => p.type === 'weekday')?.value ?? '',
  };
}

export type PulseJob = 'morning' | 'evening' | 'weekly' | 'purge';

export function jobsAt(at: Date): PulseJob[] {
  const { hour, weekday } = istanbulClock(at);
  const jobs: PulseJob[] = [];
  if (hour === 11) jobs.push('morning');
  if (hour === 19) jobs.push('evening');
  if (hour === 20 && weekday === 'Sun') jobs.push('weekly');
  if (hour === 3) jobs.push('purge');
  return jobs;
}

export async function runPulseJobs(env: Env, db: SupabaseClient, at: Date): Promise<void> {
  for (const job of jobsAt(at)) {
    try {
      if (job === 'morning') await runMorningJob(env, db);
      if (job === 'evening') await runEveningJob(env, db);
      if (job === 'weekly') await runWeeklySummaryJob(env, db);
      if (job === 'purge') {
        const count = await deleteEndedPairsBefore(db, ENDED_PAIR_RETENTION_DAYS);
        if (count > 0) console.log(`${count} sonlandırılmış eşleşme kalıcı silindi.`);
      }
    } catch (error) {
      console.warn(`Nabız işi başarısız (${job}): ${(error as Error).message}`);
    }
  }
}

async function tokensFor(db: SupabaseClient, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await db.from('user_push_tokens').select('user_id, fcm_token').in('user_id', userIds);
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as { user_id: string; fcm_token: string }[]).map((t) => [t.user_id, t.fcm_token]));
}

// Bir çalıştırmadaki bildirim sayısını sınırlar; sınır dolunca kalanları sayar.
class PushBudget {
  private used = 0;
  skipped = 0;

  // n bildirimlik yer ayırır; yer yoksa hiçbirini ayırmaz.
  reserve(n: number): boolean {
    if (this.used + n > MAX_PUSHES_PER_RUN) {
      this.skipped += n;
      return false;
    }
    this.used += n;
    return true;
  }

  report(job: string): void {
    if (this.skipped > 0) console.warn(`${job}: istek sınırı nedeniyle ${this.skipped} bildirim gönderilmedi.`);
  }
}

// Sabah: her aktif eşleşme için bugünün satırı açılır (zaten varsa dokunulmaz)
// ve iki tarafa da soru gönderilir. Bildirim gövdesi sorunun kendisi:
// bildirimdeki 1-5 düğmeleriyle uygulama açılmadan cevaplanabiliyor.
export async function runMorningJob(env: Env, db: SupabaseClient): Promise<void> {
  const pairs = (await findActivePairs(db)).filter((p) => p.user_id_b);
  if (pairs.length === 0) return;
  const today = todayDateString();

  const { error: upsertError } = await db.from('pulse_checkins').upsert(
    pairs.map((pair) => ({
      pair_id: pair.id,
      checkin_date: today,
      question_key: pickPulseQuestion(pair.test_id, new Date(today))?.id ?? 'default',
    })),
    { onConflict: 'pair_id,checkin_date', ignoreDuplicates: true },
  );
  if (upsertError) throw new Error(upsertError.message);

  const { data, error } = await db
    .from('pulse_checkins')
    .select()
    .eq('checkin_date', today)
    .in('pair_id', pairs.map((p) => p.id))
    .is('morning_push_sent_at', null);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as PulseCheckinRow[];
  if (rows.length === 0) return;

  const pairsById = new Map(pairs.map((p) => [p.id, p]));
  const tokens = await tokensFor(db, pairs.flatMap((p) => [p.user_id_a, p.user_id_b as string]));
  const budget = new PushBudget();
  const done: string[] = [];

  for (const row of rows) {
    const pair = pairsById.get(row.pair_id);
    if (!pair) continue;
    const targets = [tokens.get(pair.user_id_a), tokens.get(pair.user_id_b as string)].filter(
      (t): t is string => Boolean(t),
    );
    // Eşleşmenin iki bildirimi birlikte gider ya da hiç gitmez; yarım kalan
    // eşleşme "gönderildi" işaretlenmez.
    if (!budget.reserve(targets.length)) continue;
    const body =
      findPulseQuestionById(pair.test_id, row.question_key)?.text ?? 'Partnerinle günlük check-in seni bekliyor.';
    for (const token of targets) {
      await sendPulseReady(env, token, pair.id, 'morning', 'Bugünkü nabız hazır', body, { checkinId: row.id });
    }
    done.push(row.id);
  }

  if (done.length > 0) {
    await db.from('pulse_checkins').update({ morning_push_sent_at: new Date().toISOString() }).in('id', done);
  }
  budget.report('Sabah nabzı');
}

// Akşam: bugünü cevaplamamış ve henüz hatırlatılmamış her tarafa.
export async function runEveningJob(env: Env, db: SupabaseClient): Promise<void> {
  const { data, error } = await db.from('pulse_checkins').select().eq('checkin_date', todayDateString());
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as PulseCheckinRow[];
  if (rows.length === 0) return;

  const { data: pairData, error: pairError } = await db
    .from('pulse_pairs')
    .select()
    .in('id', [...new Set(rows.map((r) => r.pair_id))]);
  if (pairError) throw new Error(pairError.message);
  const pairsById = new Map(((pairData ?? []) as PulsePairRow[]).map((p) => [p.id, p]));
  const tokens = await tokensFor(
    db,
    [...pairsById.values()].flatMap((p) => (p.user_id_b ? [p.user_id_a, p.user_id_b] : [])),
  );

  const budget = new PushBudget();
  const notified = { evening_notified_a_at: [] as string[], evening_notified_b_at: [] as string[] };

  for (const row of rows) {
    const pair = pairsById.get(row.pair_id);
    if (!pair?.user_id_b) continue;
    const targets = [
      { userId: pair.user_id_a, answered: row.answer_a != null, partnerAnswered: row.answer_b != null, field: 'evening_notified_a_at' as const },
      { userId: pair.user_id_b, answered: row.answer_b != null, partnerAnswered: row.answer_a != null, field: 'evening_notified_b_at' as const },
    ];
    for (const target of targets) {
      if (target.answered || row[target.field]) continue;
      const token = tokens.get(target.userId);
      if (!token || !budget.reserve(1)) continue;

      const question = findPulseQuestionById(pair.test_id, row.question_key)?.text;
      const lead = target.partnerAnswered ? 'Partnerin yanıtladı, sıra sende' : 'Bugünkü soruyu henüz yanıtlamadın';
      const body = question ? `${lead}: ${question}` : `${lead}.`;
      await sendPulseReady(env, token, pair.id, 'partner_answered', 'Bugünün nabzı', body, { checkinId: row.id });
      notified[target.field].push(row.id);
    }
  }

  const now = new Date().toISOString();
  for (const [field, ids] of Object.entries(notified)) {
    if (ids.length > 0) await db.from('pulse_checkins').update({ [field]: now }).in('id', ids);
  }
  budget.report('Akşam hatırlatması');
}

// Pazar akşamı: son 7 günün özeti. Haftada bir koştuğu için ayrı bir
// "gönderildi" kolonu yok.
export async function runWeeklySummaryJob(env: Env, db: SupabaseClient): Promise<void> {
  const pairs = (await findActivePairs(db)).filter((p) => p.user_id_b);
  if (pairs.length === 0) return;

  const weekStart = daysAgoDateString(6);
  const { data, error } = await db
    .from('pulse_checkins')
    .select()
    .in('pair_id', pairs.map((p) => p.id))
    .gte('checkin_date', weekStart)
    .order('checkin_date', { ascending: true });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as PulseCheckinRow[];

  const tokens = await tokensFor(db, pairs.flatMap((p) => [p.user_id_a, p.user_id_b as string]));
  const budget = new PushBudget();

  for (const pair of pairs) {
    const pairRows = rows.filter((r) => r.pair_id === pair.id);
    for (const userId of [pair.user_id_a, pair.user_id_b as string]) {
      const week = summarizePulseWeek(pair.test_id, toEntries(pairRows, pair, userId));
      // Hiç cevap olmayan haftada "özetin hazır" demek boş bir bildirim olur.
      if (week.answeredDays === 0 && week.bothAnsweredDays === 0) continue;
      const token = tokens.get(userId);
      if (!token || !budget.reserve(1)) continue;
      const body =
        week.bothAnsweredDays > 0
          ? `Bu hafta ${week.bothAnsweredDays} gün birlikte cevapladınız. Haftanın özetine göz at.`
          : `Bu hafta ${week.answeredDays} gün cevapladın. Haftanın özetine göz at.`;
      await sendPulseReady(env, token, pair.id, 'weekly_summary', 'Haftalık nabız özetin hazır', body);
    }
  }
  budget.report('Haftalık özet');
}
