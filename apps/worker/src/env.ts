import type { User } from '@supabase/supabase-js';

// wrangler.jsonc'deki değişkenler, gizli değerler ve bağlamalar.
export interface Env {
  SUPABASE_URL: string;
  WEB_ORIGIN: string;
  // Gizli değerler (wrangler secret put).
  SUPABASE_SERVICE_ROLE_KEY: string;
  ADMIN_EMAILS: string;
  FIREBASE_SERVICE_ACCOUNT_BASE64?: string;
  RL_3: RateLimit;
  RL_5: RateLimit;
  RL_10: RateLimit;
  RL_30: RateLimit;
}

// İstek boyunca taşınan değerler: kimlik kontrolünden geçen kullanıcı.
export interface Variables {
  user: User;
  adminUser: User;
}

export type AppEnv = { Bindings: Env; Variables: Variables };
