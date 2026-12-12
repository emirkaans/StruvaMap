import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../env';

// Service-role istemcisi: tablolarda RLS açık ve politika yok, bütün yetki
// kontrolü bu API'de yapılıyor. İstemci isolate başına bir kez kurulur.
let cached: { url: string; key: string; client: SupabaseClient } | null = null;

export function supabase(env: Env): SupabaseClient {
  if (cached && cached.url === env.SUPABASE_URL && cached.key === env.SUPABASE_SERVICE_ROLE_KEY) {
    return cached.client;
  }
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  cached = { url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY, client };
  return client;
}
