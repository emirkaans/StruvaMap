import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPushCache, sendComparisonReady, sendPulseReady } from '../src/services/push';
import { env } from './fake-db';

// FCM HTTP v1: servis hesabıyla imzalanan JWT erişim anahtarına çevrilir,
// bildirim data-only gönderilir. Google uçları sahte fetch ile karşılanır;
// imza, testte üretilen anahtar çiftinin açık anahtarıyla doğrulanır.

let publicKey: CryptoKey;
let encodedAccount: string;
const calls: { url: string; init: RequestInit }[] = [];

function pem(der: ArrayBuffer): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)?.join('\n')}\n-----END PRIVATE KEY-----\n`;
}

function fromBase64url(value: string): Uint8Array {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

beforeEach(async () => {
  resetPushCache();
  calls.length = 0;
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  publicKey = pair.publicKey;
  const privatePem = pem((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  encodedAccount = btoa(
    JSON.stringify({ project_id: 'struvamap-test', client_email: 'push@struvamap-test.iam', private_key: privatePem }),
  );
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('oauth2')) return Response.json({ access_token: 'erisim-1', expires_in: 3600 });
    return Response.json({ name: 'projects/struvamap-test/messages/1' });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('push', () => {
  it('servis hesabı yoksa hiçbir istek atmadan devre dışı kalır', async () => {
    expect(await sendComparisonReady(env, 'fcm', 'c1')).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('JWT servis hesabının anahtarıyla imzalanır ve erişim anahtarı tekrar kullanılır', async () => {
    const withAccount = { ...env, FIREBASE_SERVICE_ACCOUNT_BASE64: encodedAccount };
    expect(await sendComparisonReady(withAccount, 'fcm-a', 'c1')).toBe(true);
    expect(await sendPulseReady(withAccount, 'fcm-b', 'pair-1', 'morning', 'Başlık', 'Gövde', { checkinId: 'ck-1' })).toBe(true);

    // Erişim anahtarı bir kez alınır, iki bildirim gider.
    expect(calls.map((c) => c.url)).toEqual([
      'https://oauth2.googleapis.com/token',
      'https://fcm.googleapis.com/v1/projects/struvamap-test/messages:send',
      'https://fcm.googleapis.com/v1/projects/struvamap-test/messages:send',
    ]);

    const assertion = new URLSearchParams(calls[0].init.body as string).get('assertion') as string;
    const [header, claims, signature] = assertion.split('.');
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      fromBase64url(signature),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(valid).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(fromBase64url(claims)))).toMatchObject({
      iss: 'push@struvamap-test.iam',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
    });

    expect((calls[1].init.headers as Record<string, string>).Authorization).toBe('Bearer erisim-1');
    expect(JSON.parse(calls[2].init.body as string)).toEqual({
      message: {
        token: 'fcm-b',
        data: { title: 'Başlık', body: 'Gövde', pairId: 'pair-1', kind: 'morning', checkinId: 'ck-1' },
      },
    });
  });

  it('FCM hatası fırlatılmaz, false döner', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('oauth2')
        ? Response.json({ access_token: 'erisim-1', expires_in: 3600 })
        : new Response('{"error":{"status":"UNREGISTERED"}}', { status: 404 }),
    );
    const withAccount = { ...env, FIREBASE_SERVICE_ACCOUNT_BASE64: encodedAccount };
    expect(await sendComparisonReady(withAccount, 'eski-token', 'c1')).toBe(false);
  });
});
