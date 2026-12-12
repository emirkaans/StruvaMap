import type { SupabaseClient, User } from '@supabase/supabase-js';
import { computeScores, type ScoreResult } from '@struva/shared';
import { internal, notFound } from '../lib/http';
import { getTest } from './tests';

// apps/api/src/results/results.service.ts'in karşılığı. Admin paneline ait
// sorgular (sayfalı liste, test başına sayım, günlük trend) Faz 5'te eklenecek.

export interface ResultRow {
  id: string;
  test_id: string;
  session_id: string;
  user_id: string | null;
  answers: Record<number, number>;
  score: ScoreResult;
  created_at: string;
  // Mobilde kullanıcının bağladığı ilişki; web'de hep null.
  relationship_id?: string | null;
}

export type PublicResultRow = Omit<ResultRow, 'session_id' | 'user_id'>;

// Herkese açık uçlarda (sonuç linki, kıyaslama sayfası) dönen satır. Sonuç
// id'si paylaşılan linklerde açıkça durduğu için session_id ve user_id dışarı
// verilmez: session_id, sahiplenme kodunda (claims) sahipliğin kanıtı.
export function toPublicResult(row: ResultRow): PublicResultRow {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { session_id, user_id, ...rest } = row;
  return rest;
}

export interface SubmitResult {
  testId: string;
  sessionId: string;
  answers: Record<number, number>;
  contextAnswers?: Record<string, string>;
}

export async function submitResult(db: SupabaseClient, dto: SubmitResult, user: User | null): Promise<ResultRow> {
  const test = await getTest(db, dto.testId); // testId geçersizse 404
  const score = computeScores(test, dto.answers, undefined, dto.contextAnswers);
  // Web anonim çalışır; mobil oturumluysa user_id de yazılır.
  const { data, error } = await db
    .from('results')
    .insert({ test_id: test.id, session_id: dto.sessionId, user_id: user?.id ?? null, answers: dto.answers, score })
    .select()
    .single();
  if (error) throw internal(error.message);
  return data as ResultRow;
}

export async function countResults(db: SupabaseClient): Promise<number> {
  const { count, error } = await db.from('results').select('*', { count: 'exact', head: true });
  if (error) throw internal(error.message);
  return count ?? 0;
}

export async function findResult(db: SupabaseClient, id: string): Promise<ResultRow> {
  const { data, error } = await db.from('results').select().eq('id', id).single();
  if (error || !data) throw notFound(`Sonuç bulunamadı: ${id}`);
  return data as ResultRow;
}

export async function findResultsBySession(
  db: SupabaseClient,
  sessionId: string,
  testId: string,
  limit = 20,
): Promise<ResultRow[]> {
  const { data, error } = await db
    .from('results')
    .select()
    .eq('session_id', sessionId)
    .eq('test_id', testId)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw internal(error.message);
  return (data ?? []) as ResultRow[];
}

export async function findResultsByUser(
  db: SupabaseClient,
  userId: string,
  testId?: string,
  limit = 20,
): Promise<ResultRow[]> {
  let query = db.from('results').select().eq('user_id', userId).order('created_at', { ascending: true }).limit(limit);
  if (testId) query = query.eq('test_id', testId);
  const { data, error } = await query;
  if (error) throw internal(error.message);
  return (data ?? []) as ResultRow[];
}
