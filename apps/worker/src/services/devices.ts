import type { SupabaseClient } from '@supabase/supabase-js';
import { internal, notFound } from '../lib/http';

// apps/api/src/devices/devices.service.ts'in karşılığı. İki ayrı token tablosu
// var: push_tokens sonuca bağlı ve kıyaslama hazır bildirimi için,
// user_push_tokens kullanıcıya bağlı ve nabız check-in bildirimleri için.

// Başkası kendi token'ını yazıp bildirimi üstlenemesin diye yalnızca sonucun sahibi.
export async function registerResultDevice(
  db: SupabaseClient,
  userId: string,
  resultId: string,
  fcmToken: string,
): Promise<void> {
  const { data: result, error: ownerError } = await db
    .from('results')
    .select('id')
    .eq('id', resultId)
    .eq('user_id', userId)
    .maybeSingle();
  if (ownerError) throw internal(ownerError.message);
  if (!result) throw notFound('Sonuç bulunamadı.');

  const { error } = await db.from('push_tokens').upsert({ result_id: resultId, fcm_token: fcmToken });
  if (error) throw internal(error.message);
}

export async function getResultDeviceToken(db: SupabaseClient, resultId: string): Promise<string | null> {
  const { data, error } = await db.from('push_tokens').select('fcm_token').eq('result_id', resultId).maybeSingle();
  if (error) throw internal(error.message);
  return data?.fcm_token ?? null;
}

export async function registerUserDevice(db: SupabaseClient, userId: string, fcmToken: string): Promise<void> {
  const { error } = await db
    .from('user_push_tokens')
    .upsert({ user_id: userId, fcm_token: fcmToken, updated_at: new Date().toISOString() });
  if (error) throw internal(error.message);
}

export async function getUserDeviceToken(db: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await db.from('user_push_tokens').select('fcm_token').eq('user_id', userId).maybeSingle();
  if (error) throw internal(error.message);
  return data?.fcm_token ?? null;
}
