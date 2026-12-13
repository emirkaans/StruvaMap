import type { SupabaseClient } from '@supabase/supabase-js';
import {
  evaluatePrediction,
  findRelationshipPatterns,
  summarizeRelationshipHistory,
  type PulseWeekSummary,
  type RelationshipHistorySummary,
  type RelationshipPattern,
  type ScoreResult,
} from '@struva/shared';
import { badRequest, forbidden, internal, notFound } from '../lib/http';
import { assertMember, findMyPairs, findPair } from './pairs';
import { getHistory } from './pulse';
import { findResult } from './results';
import { getTest, listTests } from './tests';

// apps/api/src/relationships/relationships.service.ts'in karşılığı: mobil
// kullanıcının sonuçlarını kişilere ("ilişki") bağladığı harita.

interface RelationshipRow {
  id: string;
  user_id: string;
  test_id: string;
  label: string;
  created_at: string;
  pulse_pair_id?: string | null;
  archived_at?: string | null;
}

export interface Relationship {
  id: string;
  testId: string;
  label: string;
  createdAt: string;
  archivedAt: string | null;
}

interface MapNode extends Relationship {
  testName: string;
  resultCount: number;
  latest: { resultId: string; rsi: number; indices: Record<string, number>; createdAt: string } | null;
  // Bir önceki sonucun RSI'si: düğümde değişim yönü için.
  previousRsi: number | null;
  // Bir önceki sonucun endeksleri: örüntülerde "kalıcı" ayrımı için.
  previousIndices?: Record<string, number>;
}

interface DetailResult {
  resultId: string;
  createdAt: string;
  rsi: number;
  dimensions: Record<string, number>;
  indices: Record<string, number>;
}

interface Note {
  id: string;
  body: string;
  createdAt: string;
}

interface RelationshipComparison {
  comparisonId: string;
  createdAt: string;
  myRsi: number;
  otherRsi: number;
  gap: number;
  // Kullanıcının karşı taraf için yaptığı tahminin isabeti; tahmin yoksa null.
  predictionAccuracy: number | null;
}

export interface RelationshipDetail extends Relationship {
  testName: string;
  dimensionNames: Record<string, string>;
  indexNames: Record<string, string>;
  results: DetailResult[]; // eskiden yeniye
  summary: RelationshipHistorySummary;
  // Bağlı nabız eşleşmesinin son 7 günü; bağ yoksa null.
  pulse: { pairId: string; week: PulseWeekSummary } | null;
  // Bağ yoksa ve aynı test türünde aktif eşleşme varsa, bağlanabilecek olan.
  linkablePairId: string | null;
  comparisons: RelationshipComparison[]; // eskiden yeniye
  notes: Note[]; // yeniden eskiye, en fazla NOTES_LIMIT
}

export interface RelationshipMap {
  // Arşivlenmemiş ilişkiler; harita ve örüntüler yalnız bunlardan.
  relationships: MapNode[];
  archived: MapNode[];
  // Hiçbir ilişkiye bağlanmamış sonuç sayısı.
  unassignedCount: number;
  patterns: RelationshipPattern[];
}

export interface CreateRelationship {
  testId: string;
  label: string;
}

export interface AssignResult {
  resultId: string;
  relationshipId?: string | null;
}

const NOTES_LIMIT = 50;
// Harita için bakılan en yeni sonuç sayısı; kullanıcı başına fazlasıyla yeterli.
const MAP_RESULT_LIMIT = 200;

interface MapResultRow {
  id: string;
  test_id: string;
  score: ScoreResult;
  created_at: string;
  relationship_id: string | null;
}

interface NoteRow {
  id: string;
  relationship_id: string;
  user_id: string;
  body: string;
  created_at: string;
}

function toRelationship(row: RelationshipRow): Relationship {
  return {
    id: row.id,
    testId: row.test_id,
    label: row.label,
    createdAt: row.created_at,
    archivedAt: row.archived_at ?? null,
  };
}

function toNote(row: NoteRow): Note {
  return { id: row.id, body: row.body, createdAt: row.created_at };
}

function cleanLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) throw badRequest('İlişki adı boş olamaz.');
  return trimmed;
}

async function owned(db: SupabaseClient, userId: string, id: string): Promise<RelationshipRow> {
  const { data, error } = await db.from('relationships').select().eq('id', id).maybeSingle();
  if (error) throw internal(error.message);
  if (!data) throw notFound('İlişki bulunamadı.');
  const row = data as RelationshipRow;
  if (row.user_id !== userId) throw forbidden('Bu ilişki sana ait değil.');
  return row;
}

async function updateOwned(db: SupabaseClient, id: string, values: Record<string, unknown>): Promise<Relationship> {
  const { data, error } = await db.from('relationships').update(values).eq('id', id).select().single();
  if (error) throw internal(error.message);
  return toRelationship(data as RelationshipRow);
}

export async function listRelationships(db: SupabaseClient, userId: string): Promise<Relationship[]> {
  const { data, error } = await db
    .from('relationships')
    .select()
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  if (error) throw internal(error.message);
  return ((data ?? []) as RelationshipRow[]).map(toRelationship);
}

export async function createRelationship(
  db: SupabaseClient,
  userId: string,
  dto: CreateRelationship,
): Promise<Relationship> {
  await getTest(db, dto.testId); // geçersiz testId 404
  const { data, error } = await db
    .from('relationships')
    .insert({ user_id: userId, test_id: dto.testId, label: cleanLabel(dto.label) })
    .select()
    .single();
  if (error) throw internal(error.message);
  return toRelationship(data as RelationshipRow);
}

export async function renameRelationship(
  db: SupabaseClient,
  userId: string,
  id: string,
  label: string,
): Promise<Relationship> {
  await owned(db, userId, id);
  return updateOwned(db, id, { label: cleanLabel(label) });
}

// Bağlı sonuçlar silinmez; FK "on delete set null" ile bağsız kalır.
export async function removeRelationship(db: SupabaseClient, userId: string, id: string): Promise<void> {
  await owned(db, userId, id);
  const { error } = await db.from('relationships').delete().eq('id', id);
  if (error) throw internal(error.message);
}

export async function assignResult(
  db: SupabaseClient,
  userId: string,
  dto: AssignResult,
): Promise<{ resultId: string; relationshipId: string | null }> {
  const result = await findResult(db, dto.resultId);
  if (result.user_id !== userId) throw forbidden('Bu sonuç sana ait değil.');

  const relationshipId = dto.relationshipId ?? null;
  if (relationshipId) {
    const relationship = await owned(db, userId, relationshipId);
    if (relationship.test_id !== result.test_id) throw badRequest('Sonuç ile ilişki aynı test türünde olmalı.');
  }
  const { error } = await db.from('results').update({ relationship_id: relationshipId }).eq('id', result.id);
  if (error) throw internal(error.message);
  return { resultId: result.id, relationshipId };
}

export async function relationshipMap(db: SupabaseClient, userId: string): Promise<RelationshipMap> {
  const [relationships, results, tests] = await Promise.all([
    listRelationships(db, userId),
    recentResults(db, userId),
    listTests(db, true),
  ]);
  const testsById = new Map(tests.map((t) => [t.id, t]));

  const nodes: MapNode[] = relationships.map((r) => {
    const own = results.filter((row) => row.relationship_id === r.id); // en yeni önce
    const latest = own[0];
    return {
      ...r,
      testName: testsById.get(r.testId)?.name ?? r.testId,
      resultCount: own.length,
      previousRsi: own[1]?.score.rsi ?? null,
      previousIndices: own[1]?.score.indices,
      latest: latest
        ? { resultId: latest.id, rsi: latest.score.rsi, indices: latest.score.indices, createdAt: latest.created_at }
        : null,
    };
  });

  const active = nodes.filter((n) => !n.archivedAt);
  const patterns = findRelationshipPatterns(
    active.flatMap((n) =>
      n.latest
        ? [
            {
              relationshipId: n.id,
              label: n.label,
              indices: n.latest.indices,
              previousIndices: n.previousIndices,
              indexNames: Object.fromEntries(
                Object.entries(testsById.get(n.testId)?.indices ?? {}).map(([id, def]) => [id, def.name]),
              ),
            },
          ]
        : [],
    ),
  );

  return {
    relationships: active,
    archived: nodes.filter((n) => n.archivedAt),
    unassignedCount: results.filter((row) => !row.relationship_id).length,
    patterns,
  };
}

export async function relationshipDetail(db: SupabaseClient, userId: string, id: string): Promise<RelationshipDetail> {
  const row = await owned(db, userId, id);
  const [test, results, linked] = await Promise.all([
    getTest(db, row.test_id),
    resultsOf(db, userId, id),
    linkedPulse(db, userId, row),
  ]);
  const points = results.map((r) => ({
    resultId: r.id,
    createdAt: r.created_at,
    rsi: r.score.rsi,
    dimensions: r.score.dimensions,
    indices: r.score.indices,
  }));
  return {
    ...toRelationship(row),
    testName: test.name,
    dimensionNames: Object.fromEntries(Object.entries(test.dimensions).map(([dim, def]) => [dim, def.name])),
    indexNames: Object.fromEntries(Object.entries(test.indices).map(([index, def]) => [index, def.name])),
    results: points,
    summary: summarizeRelationshipHistory(points),
    ...linked,
    comparisons: await comparisonsOf(db, results),
    notes: await notesOf(db, id),
  };
}

export async function addNote(db: SupabaseClient, userId: string, id: string, body: string): Promise<Note> {
  await owned(db, userId, id);
  const trimmed = body.trim();
  if (!trimmed) throw badRequest('Not boş olamaz.');
  const { data, error } = await db
    .from('relationship_notes')
    .insert({ relationship_id: id, user_id: userId, body: trimmed })
    .select()
    .single();
  if (error) throw internal(error.message);
  return toNote(data as NoteRow);
}

export async function deleteNote(db: SupabaseClient, userId: string, id: string, noteId: string): Promise<void> {
  await owned(db, userId, id);
  const { error } = await db.from('relationship_notes').delete().eq('id', noteId).eq('relationship_id', id);
  if (error) throw internal(error.message);
}

export async function setArchived(
  db: SupabaseClient,
  userId: string,
  id: string,
  archived: boolean,
): Promise<Relationship> {
  await owned(db, userId, id);
  return updateOwned(db, id, { archived_at: archived ? new Date().toISOString() : null });
}

export async function linkPulse(
  db: SupabaseClient,
  userId: string,
  id: string,
  pairId: string | null,
): Promise<Relationship> {
  const row = await owned(db, userId, id);
  if (pairId) {
    const pair = await findPair(db, pairId);
    assertMember(pair, userId);
    if (pair.status !== 'active') throw badRequest('Eşleşme henüz kabul edilmedi.');
    if (pair.test_id !== row.test_id) throw badRequest('Eşleşme ile ilişki aynı test türünde olmalı.');
  }
  return updateOwned(db, id, { pulse_pair_id: pairId });
}

// En iyi çaba: not tablosu okunamazsa detay notsuz döner.
async function notesOf(db: SupabaseClient, relationshipId: string): Promise<Note[]> {
  const { data, error } = await db
    .from('relationship_notes')
    .select()
    .eq('relationship_id', relationshipId)
    .order('created_at', { ascending: false })
    .limit(NOTES_LIMIT);
  if (error || !data) return [];
  return (data as NoteRow[]).map(toNote);
}

// En iyi çaba: kıyaslamalar alınamazsa bölüm boş kalır, detay yine döner.
async function comparisonsOf(db: SupabaseClient, results: MapResultRow[]): Promise<RelationshipComparison[]> {
  if (results.length === 0) return [];
  const mine = new Map(results.map((r) => [r.id, r]));
  const idList = [...mine.keys()].join(',');
  try {
    const { data, error } = await db
      .from('comparisons')
      .select('id, result_id_a, result_id_b, created_at')
      .or(`result_id_a.in.(${idList}),result_id_b.in.(${idList})`)
      .order('created_at', { ascending: true });
    if (error || !data || data.length === 0) return [];
    const rows = data as { id: string; result_id_a: string; result_id_b: string; created_at: string }[];

    const pairsOf = rows.map((c) => {
      const myId = mine.has(c.result_id_a) ? c.result_id_a : c.result_id_b;
      return { c, myId, otherId: myId === c.result_id_a ? c.result_id_b : c.result_id_a };
    });
    const [others, predictions] = await Promise.all([
      db.from('results').select('id, score').in('id', pairsOf.map((p) => p.otherId)),
      db.from('predictions').select('result_id, dimensions').in('result_id', [...mine.keys()]),
    ]);
    const otherScores = new Map(
      ((others.data ?? []) as { id: string; score: ScoreResult }[]).map((r) => [r.id, r.score]),
    );
    const predicted = new Map(
      ((predictions.data ?? []) as { result_id: string; dimensions: Record<string, number> }[]).map((p) => [
        p.result_id,
        p.dimensions,
      ]),
    );

    return pairsOf.flatMap(({ c, myId, otherId }) => {
      const my = mine.get(myId)?.score;
      const other = otherScores.get(otherId);
      if (!my || !other) return [];
      const prediction = predicted.get(myId);
      return [
        {
          comparisonId: c.id,
          createdAt: c.created_at,
          myRsi: my.rsi,
          otherRsi: other.rsi,
          gap: Math.abs(my.rsi - other.rsi),
          predictionAccuracy: prediction
            ? (evaluatePrediction(my.dimensions, prediction, other.dimensions)?.accuracy ?? null)
            : null,
        },
      ];
    });
  } catch {
    return [];
  }
}

// En iyi çaba: nabız verisi alınamazsa ilişki detayı yine döner.
async function linkedPulse(
  db: SupabaseClient,
  userId: string,
  row: RelationshipRow,
): Promise<Pick<RelationshipDetail, 'pulse' | 'linkablePairId'>> {
  try {
    if (row.pulse_pair_id) {
      const history = await getHistory(db, userId, row.pulse_pair_id, 7);
      return { pulse: { pairId: row.pulse_pair_id, week: history.week }, linkablePairId: null };
    }
    const pairs = await findMyPairs(db, userId);
    const linkable = pairs.find((p) => p.status === 'active' && p.testId === row.test_id);
    return { pulse: null, linkablePairId: linkable?.id ?? null };
  } catch {
    return { pulse: null, linkablePairId: null };
  }
}

async function resultsOf(db: SupabaseClient, userId: string, relationshipId: string): Promise<MapResultRow[]> {
  const { data, error } = await db
    .from('results')
    .select('id, test_id, score, created_at, relationship_id')
    .eq('user_id', userId)
    .eq('relationship_id', relationshipId)
    .order('created_at', { ascending: true })
    .limit(MAP_RESULT_LIMIT);
  if (error) throw internal(error.message);
  return (data ?? []) as MapResultRow[];
}

async function recentResults(db: SupabaseClient, userId: string): Promise<MapResultRow[]> {
  const { data, error } = await db
    .from('results')
    .select('id, test_id, score, created_at, relationship_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(MAP_RESULT_LIMIT);
  if (error) throw internal(error.message);
  return (data ?? []) as MapResultRow[];
}
