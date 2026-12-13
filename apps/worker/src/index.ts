import { createApp } from './app';
import type { Env } from './env';
import { supabase } from './lib/supabase';
import { runPulseJobs } from './services/pulse-cron';

const app = createApp();

export default {
  fetch: app.fetch,
  // Saat başı çalışan tek Cron Trigger (bkz. wrangler.jsonc); hangi işin
  // çalışacağına İstanbul saatine bakarak pulse-cron.ts karar verir.
  scheduled(controller, env, ctx) {
    ctx.waitUntil(runPulseJobs(env, supabase(env), new Date(controller.scheduledTime)));
  },
} satisfies ExportedHandler<Env>;
