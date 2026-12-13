import type { SupabaseClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';
import { badRequest, conflict, internal, notFound } from '../lib/http';

// apps/api/src/claims/claims.service.ts'in karşılığı: web'de çözülen sonucu
// mobil hesaba bağlayan tek kullanımlık kod.

const CLAIM_TTL_MS = 48 * 60 * 60 * 1000; // 48 saat

interface ClaimTokenRow {
  token: string;
  result_id: string;
  expires_at: string;
  claimed_at: string | null;
  created_at: string;
}

export async function createClaim(
  db: SupabaseClient,
  resultId: string,
  sessionId: string,
): Promise<{ token: string; expiresAt: string }> {
  // Sonuç id'si paylaşılan linklerde açık; sahiplik kanıtı oturum kimliği.
  // Başka tarayıcının sonucu da "bulunamadı" döner.
  const { data: result, error: resultError } = await db
    .from('results')
    .select('id, user_id')
    .eq('id', resultId)
    .eq('session_id', sessionId)
    .maybeSingle();
  if (resultError) throw internal(resultError.message);
  if (!result) throw notFound('Sonuç bulunamadı.');
  if (result.user_id) throw conflict('Bu sonuç zaten bir hesaba bağlı.');

  // Kod panodan makineden makineye taşınıyor; tahmin edilemezlik tek savunma.
  const token = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + CLAIM_TTL_MS).toISOString();

  const { error } = await db.from('claim_tokens').insert({ token, result_id: resultId, expires_at: expiresAt });
  if (error) throw internal(error.message);
  return { token, expiresAt };
}

export async function redeemClaim(db: SupabaseClient, userId: string, token: string): Promise<{ resultId: string }> {
  const { data, error } = await db.from('claim_tokens').select().eq('token', token).maybeSingle();
  if (error) throw internal(error.message);
  if (!data) throw notFound('Kod bulunamadı.');

  const row = data as ClaimTokenRow;
  if (row.claimed_at) throw badRequest('Bu kod zaten kullanılmış.');
  if (new Date(row.expires_at).getTime() < Date.now()) throw badRequest('Kodun süresi dolmuş.');

  // Kod üretildikten sonra sonuç başka yoldan bağlanmış olabilir: kodu
  // yakmadan reddet; aynı hesapsa işlem zaten tamam.
  const { data: result, error: ownerError } = await db
    .from('results')
    .select('user_id')
    .eq('id', row.result_id)
    .maybeSingle();
  if (ownerError) throw internal(ownerError.message);
  if (!result) throw notFound('Sonuç bulunamadı.');
  if (result.user_id === userId) return { resultId: row.result_id };
  if (result.user_id) throw conflict('Bu sonuç zaten bir hesaba bağlı.');

  // Aynı kod aynı anda iki kez kullanılırsa yalnızca biri eşleşir.
  const { data: updated, error: updateError } = await db
    .from('claim_tokens')
    .update({ claimed_at: new Date().toISOString() })
    .eq('token', token)
    .is('claimed_at', null)
    .select()
    .maybeSingle();
  if (updateError) throw internal(updateError.message);
  if (!updated) throw badRequest('Bu kod az önce kullanıldı.');

  // Yalnızca hâlâ sahipsizse bağla; arada başkası aldıysa 0 satır güncellenir.
  const { data: claimed, error: resultError } = await db
    .from('results')
    .update({ user_id: userId })
    .eq('id', row.result_id)
    .is('user_id', null)
    .select('id')
    .maybeSingle();
  if (resultError) throw internal(resultError.message);
  if (!claimed) throw conflict('Bu sonuç zaten bir hesaba bağlı.');

  return { resultId: row.result_id };
}
