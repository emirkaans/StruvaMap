import type { SupabaseClient } from '@supabase/supabase-js';
import type { TestDefinition } from '@struva/shared';
import { internal, notFound } from '../lib/http';
import { assertValidTestDefinition } from './test-definition';

// apps/api/src/tests/tests.service.ts'in karşılığı.

const TEST_ORDER = ['romantic', 'friendship', 'family', 'roommate', 'work'];

export async function listTests(db: SupabaseClient, includeHidden = false): Promise<TestDefinition[]> {
  const { data, error } = await db.from('tests').select('definition');
  if (error) throw internal(error.message);
  const tests = ((data ?? []) as { definition: TestDefinition }[])
    .map((row) => row.definition)
    .filter((def) => includeHidden || def.visible !== false);
  return tests.sort((a, b) => {
    const ai = TEST_ORDER.indexOf(a.id);
    const bi = TEST_ORDER.indexOf(b.id);
    return (ai === -1 ? TEST_ORDER.length : ai) - (bi === -1 ? TEST_ORDER.length : bi);
  });
}

export async function getTest(db: SupabaseClient, testId: string): Promise<TestDefinition> {
  const { data, error } = await db.from('tests').select('definition').eq('id', testId).single();
  if (error || !data) throw notFound(`Test bulunamadı: ${testId}`);
  return (data as { definition: TestDefinition }).definition;
}

export async function updateTest(db: SupabaseClient, testId: string, definition: unknown): Promise<TestDefinition> {
  assertValidTestDefinition(definition, testId);
  const { data, error } = await db
    .from('tests')
    .update({ definition, updated_at: new Date().toISOString() })
    .eq('id', testId)
    .select('definition')
    .single();
  if (error || !data) throw notFound(`Test bulunamadı: ${testId}`);
  return (data as { definition: TestDefinition }).definition;
}
