import type { Env } from '../env';

// FCM bildirimleri Faz 4'te (FCM HTTP v1) taşınacak. O zamana kadar çağrılar
// yalnızca loglanır; Worker henüz canlı trafiği almadığı için bildirim kaybı yok.
export async function sendComparisonReady(_env: Env, _token: string, comparisonId: string): Promise<void> {
  console.log(`push (Faz 4): kıyaslama hazır bildirimi atlandı, comparison=${comparisonId}`);
}
