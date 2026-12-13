import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAll } from '../lib/fetch-all';
import { internal, notFound } from '../lib/http';

// Admin "Kullanıcılar" sayfası: uygulamadaki hesaplar (kayıtlı ve misafir).
// Uygulamada kullanıcıya "yalnızca sen görürsün" denen içerik (ilişki adları,
// notlar, nabız cevapları, güvenlik sorusu) bilerek döndürülmez, yalnızca
// sayıları. Liste ve satırlar admin_users SQL fonksiyonundan gelir: Nest
// bütün auth kullanıcılarını admin API'den sayfa sayfa çekip bellekte
// süzüyordu, bu ücretsiz plandaki istek sınırına sığmaz.

export type AdminUserType = 'all' | 'registered' | 'guest';
export type PulseStatus = 'none' | 'pending' | 'active' | 'ended';

export interface AdminUserRow {
  id: string;
  username: string | null; // misafirde null
  guest: boolean;
  createdAt: string;
  lastSignInAt: string | null;
  resultCount: number;
  pulse: PulseStatus;
  relationshipCount: number;
  hasPushToken: boolean;
}

export interface AdminUsersQuery {
  page: number;
  pageSize: number;
  q?: string;
  type?: AdminUserType;
  sort?: 'newest' | 'oldest';
}

interface PairRow {
  id: string;
  user_id_a: string;
  user_id_b: string | null;
  status: 'pending' | 'active' | 'ended';
  created_at: string;
  accepted_at: string | null;
  ended_at: string | null;
}

// Birden fazla eşleşmesi olabilir (biten ve yeni); en anlamlısı gösterilir.
const PULSE_PRIORITY: PulseStatus[] = ['active', 'pending', 'ended', 'none'];

// jsonb anahtar sırasını korumadığı için satır Nest'teki alan sırasıyla yeniden kurulur.
function toRow(raw: AdminUserRow): AdminUserRow {
  return {
    id: raw.id,
    username: raw.username,
    guest: raw.guest,
    createdAt: raw.createdAt,
    lastSignInAt: raw.lastSignInAt,
    resultCount: Number(raw.resultCount),
    pulse: raw.pulse,
    relationshipCount: Number(raw.relationshipCount),
    hasPushToken: raw.hasPushToken,
  };
}

async function usersRpc(db: SupabaseClient, args: Record<string, unknown>) {
  const { data, error } = await db.rpc('admin_users', args);
  if (error) throw internal(error.message);
  const result = data as { rows: AdminUserRow[]; total: number };
  return { rows: result.rows.map(toRow), total: Number(result.total) };
}

export function listUsers(db: SupabaseClient, query: AdminUsersQuery) {
  return usersRpc(db, {
    p_q: query.q?.trim().toLowerCase() || null,
    p_type: query.type ?? null,
    p_sort: query.sort ?? null,
    p_limit: query.pageSize,
    p_offset: (query.page - 1) * query.pageSize,
  });
}

export async function userDetail(db: SupabaseClient, id: string) {
  const { data, error } = await db.auth.admin.getUserById(id);
  if (error || !data.user) throw notFound('Kullanıcı bulunamadı.');

  const [{ rows }, results, pairs, relationships, notes, predictions] = await Promise.all([
    usersRpc(db, { p_id: id, p_limit: 1 }),
    fetchAll<{ id: string; test_id: string; created_at: string; score: { rsi?: number } }>((start, end) =>
      db
        .from('results')
        .select('id, test_id, created_at, score')
        .eq('user_id', id)
        .order('created_at', { ascending: false })
        .order('id')
        .range(start, end),
    ),
    fetchAll<PairRow>((start, end) =>
      db
        .from('pulse_pairs')
        .select('id, user_id_a, user_id_b, status, created_at, accepted_at, ended_at')
        .or(`user_id_a.eq.${id},user_id_b.eq.${id}`)
        .order('created_at', { ascending: false })
        .order('id')
        .range(start, end),
    ),
    fetchAll<{ archived_at: string | null }>((start, end) =>
      db.from('relationships').select('archived_at').eq('user_id', id).order('id').range(start, end),
    ),
    countWhere(db, 'relationship_notes', id),
    countWhere(db, 'predictions', id),
  ]);
  if (!rows[0]) throw notFound('Kullanıcı bulunamadı.');

  return {
    ...rows[0],
    results: results.map((r) => ({ id: r.id, testId: r.test_id, createdAt: r.created_at, rsi: r.score?.rsi ?? null })),
    pulseDetail: await pulseDetail(db, mainPair(pairs), id),
    counts: {
      activeRelationships: relationships.filter((r) => !r.archived_at).length,
      archivedRelationships: relationships.filter((r) => r.archived_at).length,
      notes,
      predictions,
    },
  };
}

async function countWhere(db: SupabaseClient, table: string, userId: string): Promise<number> {
  const { count, error } = await db.from(table).select('*', { count: 'exact', head: true }).eq('user_id', userId);
  if (error) throw internal(error.message);
  return count ?? 0;
}

function mainPair(pairs: PairRow[]): PairRow | undefined {
  for (const status of PULSE_PRIORITY) {
    const match = pairs.find((p) => p.status === status);
    if (match) return match; // en yeni önce sıralı
  }
  return undefined;
}

// Cevapların içeriği değil, yalnızca hangi günlerde cevap verildiği sayılır.
async function pulseDetail(db: SupabaseClient, pair: PairRow | undefined, userId: string) {
  if (!pair) {
    return { status: 'none', acceptedAt: null, endedAt: null, checkinDays: 0, ownAnsweredDays: 0, bothAnsweredDays: 0 };
  }
  const checkins = await fetchAll<{ answer_a: number | null; answer_b: number | null }>((start, end) =>
    db.from('pulse_checkins').select('answer_a, answer_b').eq('pair_id', pair.id).order('id').range(start, end),
  );
  const isA = pair.user_id_a === userId;
  return {
    status: pair.status,
    acceptedAt: pair.accepted_at,
    endedAt: pair.ended_at,
    checkinDays: checkins.length,
    ownAnsweredDays: checkins.filter((c) => (isA ? c.answer_a != null : c.answer_b != null)).length,
    bothAnsweredDays: checkins.filter((c) => c.answer_a != null && c.answer_b != null).length,
  };
}
