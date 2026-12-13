import type { Env } from '../env';

// apps/api/src/push/push.service.ts'in karşılığı. Nest firebase-admin
// kullanıyordu; Worker'da o paket çalışmadığı için FCM HTTP v1 API'si
// doğrudan çağrılır. Servis hesabıyla imzalanan bir JWT, Google'dan bir
// saatlik erişim anahtarına çevrilir ve isolate yaşadıkça yeniden kullanılır.
// İmzalama Cloudflare'in yerleşik WebCrypto'suyla yapılır, birkaç ms sürer.
//
// FIREBASE_SERVICE_ACCOUNT_BASE64 tanımlı değilse bildirimler sessizce
// devre dışı kalır; gönderemeyen çağıran taraf hata almaz, yalnızca log düşer.

export type PulsePushKind = 'morning' | 'partner_answered' | 'weekly_summary';

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

let account: { encoded: string; value: ServiceAccount } | null = null;
let accessToken: { value: string; expiresAt: number } | null = null;
let signingKey: Promise<CryptoKey> | null = null;

function serviceAccount(env: Env): ServiceAccount | null {
  const encoded = env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (!encoded) return null;
  if (account?.encoded !== encoded) {
    const json = new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
    account = { encoded, value: JSON.parse(json) as ServiceAccount };
    accessToken = null;
    signingKey = null;
  }
  return account.value;
}

function base64url(input: ArrayBuffer | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function importKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

async function getAccessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (accessToken && accessToken.expiresAt - 60 > now) return accessToken.value;

  signingKey ??= importKey(sa.private_key);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }));
  const unsigned = `${header}.${claims}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await signingKey, new TextEncoder().encode(unsigned));

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${base64url(signature)}`,
    }),
  });
  if (!res.ok) throw new Error(`FCM erişim anahtarı alınamadı: ${res.status} ${await res.text()}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  accessToken = { value: json.access_token, expiresAt: now + json.expires_in };
  return json.access_token;
}

// Bilinçli olarak yalnızca data: istemci bildirimi her zaman kendisi kurar,
// ön planda ve arka planda aynı davranış için (bkz. Android FcmService).
// Başarısızlık fırlatılmaz: kıyaslama yoklamayla, nabız akşam cron'uyla yakalanır.
async function send(env: Env, fcmToken: string, data: Record<string, string>): Promise<boolean> {
  const sa = serviceAccount(env);
  if (!sa) return false;
  try {
    const token = await getAccessToken(sa);
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token: fcmToken, data } }),
    });
    if (!res.ok) {
      console.warn(`Push gönderilemedi: ${res.status} ${await res.text()}`);
      return false;
    }
    return true;
  } catch (error) {
    console.warn(`Push gönderilemedi: ${(error as Error).message}`);
    return false;
  }
}

export function sendComparisonReady(env: Env, fcmToken: string, comparisonId: string): Promise<boolean> {
  return send(env, fcmToken, {
    title: 'Kıyaslama hazır',
    body: 'Davet ettiğin kişi testi tamamladı — sonuçlarınız hazır.',
    comparisonId,
  });
}

// checkinId: istemci 1-5 hızlı cevap düğmelerini yalnızca bu alan varsa
// gösterir (bkz. Android FcmService); cevaplanmamış günün bildirimlerinde gönderilir.
export function sendPulseReady(
  env: Env,
  fcmToken: string,
  pairId: string,
  kind: PulsePushKind,
  title: string,
  body: string,
  extra: { checkinId?: string } = {},
): Promise<boolean> {
  const data: Record<string, string> = { title, body, pairId, kind };
  if (extra.checkinId) data.checkinId = extra.checkinId;
  return send(env, fcmToken, data);
}

// Testler için: isolate'te saklanan anahtarları sıfırlar.
export function resetPushCache(): void {
  account = null;
  accessToken = null;
  signingKey = null;
}
