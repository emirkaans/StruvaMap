# StruvaMap API: Cloudflare Worker

Render'daki NestJS API'nin (`apps/api`) Cloudflare Worker sürümü. Veritabanı
aynı kalır (Supabase), değişen yalnızca API'nin çalıştığı yer. Taşıma bitene
kadar iki API yan yana durur; `api.struvamap.com` geçiş gününe kadar Render'ı
gösterir.

## Nasıl çalışır

- `src/app.ts`: Hono uygulaması. Nest'teki gibi CORS, IP başına dakikada 30
  istek genel sınırı ve aynı hata cevapları (`{ message, error, statusCode }`).
- `src/lib/validate.ts`: DTO'ların karşılığı; class-validator ile aynı mesajlar.
- `src/lib/auth.ts`: `requireUser`, `requireAdmin`, `getOptionalUser`
  (Nest'teki UserGuard, AdminGuard ve getOptionalUser).
- `src/lib/rate-limit.ts`: `limit(3 | 5 | 10 | 30)`, Nest'teki `@Throttle`.
- Her cevapta `x-struva-backend: worker` başlığı var; geçiş sırasında cevabın
  hangi API'den geldiği buradan anlaşılır.

## Komutlar

```
pnpm --filter @struva/worker dev        # yerelde, http://localhost:8787
pnpm --filter @struva/worker test
pnpm --filter @struva/worker deploy     # *.workers.dev adresine yükler
```

Yerelde çalıştırmak için `apps/worker/.dev.vars` dosyasına gizli değerleri yaz
(bu dosya repoya girmez):

```
SUPABASE_SERVICE_ROLE_KEY=...
ADMIN_EMAILS=...
FIREBASE_SERVICE_ACCOUNT_BASE64=...
```

Cloudflare'e bir kez girilir:

```
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put ADMIN_EMAILS
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_BASE64
```

## Taşıma planı

| Faz | Kapsam | Durum |
|---|---|---|
| 0 | İskelet: yönlendirici, Supabase, kimlik, istek sınırı, CORS, hata ve doğrulama biçimi | tamam |
| 1 | tests, results, share, events, contact (admin uçları Faz 5'te) | tamam |
| 2 | auth, claims, devices, comparisons, predictions (kıyaslama bildirimi Faz 4'te) | tamam |
| 3 | pairs, pulse, relationships (nabız bildirimleri Faz 4'te) | tamam |
| 4 | Push bildirimleri (FCM HTTP v1) ve nabız zamanlayıcısı (tek saatlik Cron Trigger) | tamam |
| 5 | Admin paneli (istatistikler Supabase SQL fonksiyonlarında) | tamam |
| 6 | Cevap karşılaştırması, `api.struvamap.com`'un Worker'a yönlendirilmesi, Render'ın kapatılması | |
| 7 | Web sitesinin Netlify'dan aynı Worker'a alınması | |
