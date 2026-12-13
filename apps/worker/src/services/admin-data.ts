import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAll } from '../lib/fetch-all';
import { badRequest, internal, notFound } from '../lib/http';

// apps/api/src/admin/admin-data.service.ts'in karşılığı: kişisel veri silme
// talepleri (gizlilik sayfası: "sonuç ya da davet bağlantısıyla bize ulaş").
// Bağlantıdaki kimlikten oturum bulunur; silme oturum bazında yapılır, çünkü
// aynı cihazın bütün sonuçları ve olayları aynı session_id'yi taşır.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// Bağlantının tamamı ya da yalnızca kimlik yapıştırılabilir; ilk UUID alınır.
export function extractId(input: string): string | null {
  return input.match(UUID)?.[0].toLowerCase() ?? null;
}

interface ResultRow {
  id: string;
  test_id: string;
  session_id: string;
  user_id: string | null;
  created_at: string;
}

async function resultById(db: SupabaseClient, id: string): Promise<ResultRow | null> {
  const { data, error } = await db
    .from('results')
    .select('id, test_id, session_id, user_id, created_at')
    .eq('id', id)
    .maybeSingle();
  if (error) throw internal(error.message);
  return data as ResultRow | null;
}

function sessionResults(db: SupabaseClient, sessionId: string): Promise<ResultRow[]> {
  return fetchAll<ResultRow>((start, end) =>
    db
      .from('results')
      .select('id, test_id, session_id, user_id, created_at')
      .eq('session_id', sessionId)
      .order('created_at')
      .order('id')
      .range(start, end),
  );
}

async function eventCount(db: SupabaseClient, sessionId: string): Promise<number> {
  const { count, error } = await db
    .from('events')
    .select('*', { count: 'exact', head: true })
    .eq('session_id', sessionId);
  if (error) throw internal(error.message);
  return count ?? 0;
}

async function sessionData(db: SupabaseClient, sessionId: string) {
  const [results, events] = await Promise.all([sessionResults(db, sessionId), eventCount(db, sessionId)]);
  let comparisonCount = 0;
  if (results.length > 0) {
    const list = results.map((r) => r.id).join(',');
    const { count, error } = await db
      .from('comparisons')
      .select('*', { count: 'exact', head: true })
      .or(`result_id_a.in.(${list}),result_id_b.in.(${list})`);
    if (error) throw internal(error.message);
    comparisonCount = count ?? 0;
  }
  return {
    sessionId,
    results: results.map((r) => ({
      id: r.id,
      testId: r.test_id,
      createdAt: r.created_at,
      linkedToAccount: r.user_id != null,
    })),
    comparisonCount,
    eventCount: events,
  };
}

export async function lookupData(db: SupabaseClient, input: string) {
  const id = extractId(input);
  if (!id) throw badRequest('Bağlantıda geçerli bir kimlik bulunamadı.');

  const result = await resultById(db, id);
  if (result) return { matchedAs: 'result', sessions: [await sessionData(db, result.session_id)] };

  const { data: comparison, error } = await db
    .from('comparisons')
    .select('result_id_a, result_id_b')
    .eq('id', id)
    .maybeSingle();
  if (error) throw internal(error.message);
  if (!comparison) throw notFound('Bu kimlikle sonuç ya da kıyaslama bulunamadı.');

  const results = await Promise.all([resultById(db, comparison.result_id_a), resultById(db, comparison.result_id_b)]);
  const sessionIds = [...new Set(results.flatMap((r) => (r ? [r.session_id] : [])))];
  return { matchedAs: 'comparison', sessions: await Promise.all(sessionIds.map((s) => sessionData(db, s))) };
}

// Sıra önemli: kıyaslamalar sonuçlara cascade olmadan bağlı, önce onlar
// silinmezse sonuç silinemez. Tahmin, bildirim kaydı ve claim kodları sonuçla
// birlikte cascade ile gider.
export async function deleteSessionData(db: SupabaseClient, sessionId: string) {
  const resultIds = (await sessionResults(db, sessionId)).map((r) => r.id);
  if (resultIds.length === 0 && (await eventCount(db, sessionId)) === 0) {
    throw notFound('Bu oturuma ait veri bulunamadı.');
  }

  let comparisons = 0;
  let results = 0;
  if (resultIds.length > 0) {
    const list = resultIds.join(',');
    const { data: deletedComparisons, error: comparisonError } = await db
      .from('comparisons')
      .delete()
      .or(`result_id_a.in.(${list}),result_id_b.in.(${list})`)
      .select('id');
    if (comparisonError) throw internal(comparisonError.message);
    comparisons = deletedComparisons?.length ?? 0;

    const { data: deletedResults, error: resultError } = await db
      .from('results')
      .delete()
      .eq('session_id', sessionId)
      .select('id');
    if (resultError) throw internal(resultError.message);
    results = deletedResults?.length ?? 0;
  }

  const { count: events, error: eventError } = await db
    .from('events')
    .delete({ count: 'exact' })
    .eq('session_id', sessionId);
  if (eventError) throw internal(eventError.message);

  return { comparisons, results, events: events ?? 0 };
}
