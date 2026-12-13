import type { Env } from '../env';

// FCM bildirimleri Faz 4'te (FCM HTTP v1) taşınacak. O zamana kadar çağrılar
// yalnızca loglanır; Worker henüz canlı trafiği almadığı için bildirim kaybı yok.
export async function sendComparisonReady(_env: Env, _token: string, comparisonId: string): Promise<void> {
  console.log(`push (Faz 4): kıyaslama hazır bildirimi atlandı, comparison=${comparisonId}`);
}

export type PulsePushKind = 'morning' | 'partner_answered' | 'weekly_summary';

// checkinId: istemci 1-5 hızlı cevap düğmelerini yalnızca bu alan varsa
// gösterir (bkz. Android FcmService).
export async function sendPulseReady(
  _env: Env,
  _token: string,
  pairId: string,
  kind: PulsePushKind,
  _title: string,
  _body: string,
  _extra: { checkinId?: string } = {},
): Promise<void> {
  console.log(`push (Faz 4): nabız bildirimi atlandı, pair=${pairId} kind=${kind}`);
}
