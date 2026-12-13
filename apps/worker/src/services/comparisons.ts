import type { SupabaseClient } from '@supabase/supabase-js';
import { evaluatePrediction, type PredictionSummary } from '@struva/shared';
import { badRequest, internal, notFound } from '../lib/http';
import { findResult, toPublicResult } from './results';

// apps/api/src/comparisons/comparisons.service.ts'in karşılığı. Admin
// sorguları (sayfalı liste, günlük trend) Faz 5'te eklenecek.

export interface ComparisonRow {
  id: string;
  test_id: string;
  result_id_a: string;
  result_id_b: string;
  created_at: string;
}

export interface CreateComparison {
  resultIdA: string;
  resultIdB: string;
}

export async function createComparison(db: SupabaseClient, dto: CreateComparison): Promise<ComparisonRow> {
  const [a, b] = await Promise.all([findResult(db, dto.resultIdA), findResult(db, dto.resultIdB)]);
  if (a.test_id !== b.test_id) throw badRequest('İki sonuç aynı test türüne ait olmalı.');

  const { data, error } = await db
    .from('comparisons')
    .insert({ test_id: a.test_id, result_id_a: a.id, result_id_b: b.id })
    .select()
    .single();
  if (error) throw internal(error.message);
  return data as ComparisonRow;
}

export async function findComparison(db: SupabaseClient, id: string) {
  const { data, error } = await db.from('comparisons').select().eq('id', id).single();
  if (error || !data) throw notFound(`Kıyaslama bulunamadı: ${id}`);
  return hydrate(db, data as ComparisonRow);
}

// Davet edenin sonuç sayfası karşı taraf testi bitirene kadar bunu yoklar;
// henüz yoksa 404 değil null döner.
export async function findComparisonByResult(db: SupabaseClient, resultId: string) {
  for (const column of ['result_id_a', 'result_id_b']) {
    const { data, error } = await db
      .from('comparisons')
      .select()
      .eq(column, resultId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw internal(error.message);
    if (data) return hydrate(db, data as ComparisonRow);
  }
  return null;
}

async function hydrate(db: SupabaseClient, row: ComparisonRow) {
  const [a, b, predicted] = await Promise.all([
    findResult(db, row.result_id_a),
    findResult(db, row.result_id_b),
    findPredictions(db, [row.result_id_a, row.result_id_b]),
  ]);

  // Her taraf için: karşı taraf hakkındaki tahmini ne kadar isabetliydi.
  const evaluate = (
    ownId: string,
    own: Record<string, number>,
    actual: Record<string, number>,
  ): PredictionSummary | null => {
    const prediction = predicted.get(ownId);
    return prediction ? evaluatePrediction(own, prediction, actual) : null;
  };

  return {
    id: row.id,
    testId: row.test_id,
    a: toPublicResult(a),
    b: toPublicResult(b),
    predictions: {
      a: evaluate(a.id, a.score.dimensions, b.score.dimensions),
      b: evaluate(b.id, b.score.dimensions, a.score.dimensions),
    },
  };
}

// En iyi çaba: sorgu başarısızsa kıyaslama tahminsiz döner.
async function findPredictions(db: SupabaseClient, resultIds: string[]): Promise<Map<string, Record<string, number>>> {
  const { data, error } = await db.from('predictions').select('result_id, dimensions').in('result_id', resultIds);
  if (error || !data) return new Map();
  return new Map(
    (data as { result_id: string; dimensions: Record<string, number> }[]).map((p) => [p.result_id, p.dimensions]),
  );
}
