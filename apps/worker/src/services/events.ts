import type { SupabaseClient } from '@supabase/supabase-js';

// apps/api/src/events'in karşılığı. Admin istatistik sorguları Faz 5'te eklenecek.

export const EVENT_NAMES = [
  'landing_view',
  'test_start',
  'test_progress',
  'test_complete',
  'result_view',
  'comparison_view',
  'comparison_ready',
  'invite_copied',
  'link_copied',
  'share_image_download',
  'print_pdf',
  'playstore_click',
  // Android: nabız cevabı; props.source = app | notification | widget.
  'pulse_answer',
  // Android: kıyaslama öncesi karşı taraf için tahmin kaydedildi.
  'prediction_saved',
] as const;

export type EventName = (typeof EVENT_NAMES)[number];

// Olayın geldiği istemci. İstemci göndermez; isteğin User-Agent'ından çıkarılır
// ve props.platform'a yazılır. User-Agent'ın kendisi saklanmaz.
export const PLATFORMS = ['web', 'android'] as const;
export type Platform = (typeof PLATFORMS)[number];

// Android istemcisi Retrofit/OkHttp ile istek atar ("okhttp/4.x").
export function platformFromUserAgent(userAgent: string | undefined): Platform {
  return userAgent && /okhttp/i.test(userAgent) ? 'android' : 'web';
}

export interface TrackEvent {
  name: EventName;
  sessionId: string;
  testId?: string;
  props?: Record<string, string | number | boolean>;
}

// Ölçüm kaydı kullanıcı akışını asla bozmaz: yazma başarısız olursa yalnızca loglanır.
export async function trackEvent(db: SupabaseClient, dto: TrackEvent, platform: Platform): Promise<void> {
  const { error } = await db.from('events').insert({
    name: dto.name,
    session_id: dto.sessionId,
    test_id: dto.testId ?? null,
    props: { ...(dto.props ?? {}), platform },
  });
  if (error) console.warn(`Olay kaydedilemedi (${dto.name}): ${error.message}`);
}
