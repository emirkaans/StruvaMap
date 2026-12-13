import type { SupabaseClient } from '@supabase/supabase-js';
import { PULSE_QUESTIONS } from '@struva/shared';
import { badRequest, forbidden, internal, notFound } from '../lib/http';

// apps/api/src/pairs/pairs.service.ts'in karşılığı: iki kullanıcıyı günlük
// nabız için kalıcı olarak eşleştiren davet kodu akışı.

export interface PulsePairRow {
  id: string;
  test_id: string;
  user_id_a: string;
  user_id_b: string | null;
  invite_code: string;
  status: 'pending' | 'active' | 'ended';
  created_at: string;
  accepted_at: string | null;
  ended_at: string | null;
  ended_by: string | null;
}

export interface Pair {
  id: string;
  testId: string;
  status: 'pending' | 'active' | 'ended';
  inviteCode: string;
  partnerUsername: string | null;
  createdAt: string;
  // Yalnızca status 'ended' iken anlamlı: ekrandaki metin buna göre seçilir.
  endedByMe: boolean | null;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 0/O, 1/I gibi karışanlar yok
const CODE_LENGTH = 6;
const MAX_CODE_ATTEMPTS = 5;

// 32 karakter 256'yı tam böldüğü için bayt % 32 eşit dağılır.
function generateInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

export async function createInvite(db: SupabaseClient, userId: string, testId: string): Promise<Pair> {
  if (!PULSE_QUESTIONS[testId] || PULSE_QUESTIONS[testId].length === 0) {
    throw badRequest('Bu test türü için henüz günlük nabız sorusu tanımlı değil.');
  }
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const { data, error } = await db
      .from('pulse_pairs')
      .insert({ test_id: testId, user_id_a: userId, invite_code: generateInviteCode() })
      .select()
      .single();
    if (!error) return toPair(db, data as PulsePairRow, userId);
    // Kod çakışması (unique_violation) yeniden denenir, başka hata fırlatılır.
    if (error.code !== '23505') throw internal(error.message);
  }
  throw internal('Davet kodu üretilemedi, tekrar dene.');
}

export async function acceptInvite(db: SupabaseClient, userId: string, inviteCode: string): Promise<Pair> {
  const { data, error } = await db.from('pulse_pairs').select().eq('invite_code', inviteCode.toUpperCase()).maybeSingle();
  if (error) throw internal(error.message);
  if (!data) throw notFound('Davet kodu bulunamadı.');

  const row = data as PulsePairRow;
  if (row.status !== 'pending') throw badRequest('Bu davet kodu zaten kullanılmış.');
  if (row.user_id_a === userId) throw badRequest('Kendi davetini kabul edemezsin.');

  // İki kişi aynı anda kabul ederse ikincisi 0 satır günceller.
  const { data: updated, error: updateError } = await db
    .from('pulse_pairs')
    .update({ user_id_b: userId, status: 'active', accepted_at: new Date().toISOString() })
    .eq('id', row.id)
    .eq('status', 'pending')
    .select()
    .maybeSingle();
  if (updateError) throw internal(updateError.message);
  if (!updated) throw badRequest('Bu davet kodu az önce kullanıldı.');
  return toPair(db, updated as PulsePairRow, userId);
}

// Satır silinmez, status 'ended' olur. Yalnızca aktif eşleşme sonlandırılabilir.
export async function endPair(db: SupabaseClient, userId: string, pairId: string): Promise<void> {
  const pair = await findPair(db, pairId);
  assertMember(pair, userId);
  if (pair.status !== 'active') throw badRequest('Bu eşleşme zaten aktif değil.');
  const { error } = await db
    .from('pulse_pairs')
    .update({ status: 'ended', ended_at: new Date().toISOString(), ended_by: userId })
    .eq('id', pairId)
    .eq('status', 'active');
  if (error) throw internal(error.message);
}

export async function findMyPairs(db: SupabaseClient, userId: string): Promise<Pair[]> {
  const { data, error } = await db
    .from('pulse_pairs')
    .select()
    .or(`user_id_a.eq.${userId},user_id_b.eq.${userId}`)
    .order('created_at', { ascending: false });
  if (error) throw internal(error.message);
  return Promise.all(((data ?? []) as PulsePairRow[]).map((row) => toPair(db, row, userId)));
}

export async function findPair(db: SupabaseClient, id: string): Promise<PulsePairRow> {
  const { data, error } = await db.from('pulse_pairs').select().eq('id', id).maybeSingle();
  if (error) throw internal(error.message);
  if (!data) throw notFound('Eşleşme bulunamadı.');
  return data as PulsePairRow;
}

export async function findActivePairs(db: SupabaseClient): Promise<PulsePairRow[]> {
  const { data, error } = await db.from('pulse_pairs').select().eq('status', 'active');
  if (error) throw internal(error.message);
  return (data ?? []) as PulsePairRow[];
}

// Satır silinince pulse_checkins cascade ile gider, relationships.pulse_pair_id null olur.
export async function deleteEndedPairsBefore(db: SupabaseClient, retentionDays: number): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const { data, error } = await db
    .from('pulse_pairs')
    .delete()
    .eq('status', 'ended')
    .lt('ended_at', cutoff.toISOString())
    .select('id');
  if (error) throw internal(error.message);
  return data?.length ?? 0;
}

export function assertMember(pair: PulsePairRow, userId: string): void {
  if (pair.user_id_a !== userId && pair.user_id_b !== userId) throw forbidden('Bu eşleşmeye erişimin yok.');
}

async function toPair(db: SupabaseClient, row: PulsePairRow, callerId: string): Promise<Pair> {
  const partnerId = row.user_id_a === callerId ? row.user_id_b : row.user_id_a;
  const partnerUsername = partnerId ? await getUsername(db, partnerId) : null;
  return {
    id: row.id,
    testId: row.test_id,
    status: row.status,
    inviteCode: row.invite_code,
    partnerUsername,
    createdAt: row.created_at,
    endedByMe: row.status === 'ended' ? row.ended_by === callerId : null,
  };
}

async function getUsername(db: SupabaseClient, userId: string): Promise<string | null> {
  const { data } = await db.from('profiles').select('username').eq('id', userId).maybeSingle();
  return data?.username ?? null;
}
