import type { SupabaseClient } from '@supabase/supabase-js';
import { badRequest, conflict, forbidden, internal } from '../lib/http';
import { findResult, type ResultRow } from './results';
import { getTest } from './tests';

// apps/api/src/predictions/predictions.service.ts'in karşılığı: mobil
// kullanıcının, kıyaslama çıkmadan önce karşı taraf hakkındaki tahmini.

interface PredictionRow {
  result_id: string;
  user_id: string;
  dimensions: Record<string, number>;
  created_at: string;
  updated_at: string;
}

export interface Prediction {
  resultId: string;
  dimensions: Record<string, number>;
  updatedAt: string;
}

export interface SavePrediction {
  resultId: string;
  dimensions: Record<string, number>;
}

function toPrediction(row: PredictionRow): Prediction {
  return { resultId: row.result_id, dimensions: row.dimensions, updatedAt: row.updated_at };
}

async function ownedResult(db: SupabaseClient, userId: string, resultId: string): Promise<ResultRow> {
  const result = await findResult(db, resultId);
  if (result.user_id !== userId) throw forbidden('Bu sonuç sana ait değil.');
  return result;
}

async function hasComparison(db: SupabaseClient, resultId: string): Promise<boolean> {
  const { data, error } = await db
    .from('comparisons')
    .select('id')
    .or(`result_id_a.eq.${resultId},result_id_b.eq.${resultId}`)
    .limit(1);
  if (error) throw internal(error.message);
  return (data ?? []).length > 0;
}

export function assertValidDimensions(expected: string[], given: Record<string, unknown>): void {
  const keys = Object.keys(given);
  const sameKeys = keys.length === expected.length && expected.every((dim) => keys.includes(dim));
  if (!sameKeys) throw badRequest(`Tahmin tüm boyutları içermeli: ${expected.join(', ')}`);
  for (const [dim, value] of Object.entries(given)) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
      throw badRequest(`Geçersiz tahmin değeri (${dim}): 0-100 arası tam sayı olmalı.`);
    }
  }
}

export async function savePrediction(db: SupabaseClient, userId: string, dto: SavePrediction): Promise<Prediction> {
  const result = await ownedResult(db, userId, dto.resultId);

  // Kıyaslama çıktıktan sonra tahmin gerçek skorlar görülerek düzeltilebilirdi.
  if (await hasComparison(db, result.id)) {
    throw conflict('Kıyaslama zaten hazır; tahmin artık değiştirilemez.');
  }

  const test = await getTest(db, result.test_id);
  assertValidDimensions(Object.keys(test.dimensions), dto.dimensions);

  const { data, error } = await db
    .from('predictions')
    .upsert(
      { result_id: result.id, user_id: userId, dimensions: dto.dimensions, updated_at: new Date().toISOString() },
      { onConflict: 'result_id' },
    )
    .select()
    .single();
  if (error) throw internal(error.message);
  return toPrediction(data as PredictionRow);
}

export async function findMyPrediction(db: SupabaseClient, userId: string, resultId: string): Promise<Prediction | null> {
  const result = await ownedResult(db, userId, resultId);
  const { data, error } = await db.from('predictions').select().eq('result_id', result.id).maybeSingle();
  if (error) throw internal(error.message);
  return data ? toPrediction(data as PredictionRow) : null;
}
