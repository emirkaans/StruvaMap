import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { limit } from '../lib/rate-limit';
import { supabase } from '../lib/supabase';
import { readJson, validate, type Schema } from '../lib/validate';
import {
  USERNAME_MESSAGE,
  USERNAME_REGEX,
  changeUsername,
  completeProfile,
  deleteAccount,
  getOwnSecurityQuestion,
  getSecurityQuestion,
  register,
  resetPassword,
  setSecurityQuestion,
  type Register,
  type ResetPassword,
  type SetSecurityQuestion,
} from '../services/auth';
import { createClaim, redeemClaim } from '../services/claims';
import { createComparison, findComparison, findComparisonByResult, type CreateComparison } from '../services/comparisons';
import { getResultDeviceToken, registerResultDevice, registerUserDevice } from '../services/devices';
import { findMyPrediction, savePrediction, type SavePrediction } from '../services/predictions';
import { sendComparisonReady } from '../services/push';

// Faz 2: hesap uçları (Nest'teki auth, claims, devices, comparisons ve
// predictions modülleri). Sıra Nest'teki gibi: önce istek sınırı, sonra
// oturum kontrolü, en son gövde doğrulaması.

// Nest bir uç null ya da hiçbir şey döndürdüğünde gövdesiz cevap verir;
// istemciler "henüz yok" durumunu böyle anlıyor.
function jsonOrEmpty(c: Context<AppEnv>, value: unknown, status: 200 | 201 = 200) {
  return value == null ? c.body(null, status) : c.json(value, status);
}

const REGISTER: Schema = {
  username: { type: 'string', matches: USERNAME_REGEX, matchesMessage: USERNAME_MESSAGE },
  password: { type: 'string', length: [8, 72] },
  securityQuestion: { type: 'string', optional: true, length: [4, 200] },
  securityAnswer: { type: 'string', optional: true, length: [1, 200] },
};

const required = { type: 'string', notEmpty: true } as const;

// --- /auth ---
export const authRoutes = new Hono<AppEnv>()
  .post('/register', limit(5), async (c) => {
    const dto = validate<Register>(REGISTER, await readJson(c.req.raw));
    return c.json(await register(supabase(c.env), dto), 201);
  })
  .patch('/complete-profile', limit(5), requireUser, async (c) => {
    const dto = validate<Register>(REGISTER, await readJson(c.req.raw));
    return c.json(await completeProfile(supabase(c.env), c.var.user.id, dto));
  })
  .get('/security-question', limit(10), async (c) =>
    c.json(await getSecurityQuestion(supabase(c.env), c.req.query('username'))),
  )
  .post('/reset-password', limit(5), async (c) => {
    const dto = validate<ResetPassword>(
      {
        username: { type: 'string', matches: USERNAME_REGEX },
        securityAnswer: { type: 'string', length: [1, 200] },
        newPassword: { type: 'string', length: [8, 72] },
      },
      await readJson(c.req.raw),
    );
    return c.json(await resetPassword(supabase(c.env), dto), 201);
  })
  .patch('/username', limit(5), requireUser, async (c) => {
    const dto = validate<{ newUsername: string }>(
      { newUsername: { type: 'string', matches: USERNAME_REGEX, matchesMessage: USERNAME_MESSAGE } },
      await readJson(c.req.raw),
    );
    return c.json(await changeUsername(supabase(c.env), c.var.user.id, dto.newUsername));
  })
  // Ayarlar ekranı: kayıtlı hesabın güvenlik sorusunu gösterir ve değiştirir.
  .get('/me/security-question', requireUser, async (c) =>
    c.json(await getOwnSecurityQuestion(supabase(c.env), c.var.user.id)),
  )
  .put('/me/security-question', limit(5), requireUser, async (c) => {
    const dto = validate<SetSecurityQuestion>(
      {
        currentPassword: { type: 'string', length: [8, 72] },
        securityQuestion: { type: 'string', length: [4, 200] },
        securityAnswer: { type: 'string', length: [1, 200] },
      },
      await readJson(c.req.raw),
    );
    return c.json(await setSecurityQuestion(c.env, supabase(c.env), c.var.user.id, dto));
  })
  .delete('/me', requireUser, async (c) => c.json(await deleteAccount(supabase(c.env), c.var.user.id)));

// --- /claims ---
export const claimsRoutes = new Hono<AppEnv>()
  // Kimliksiz: web'in tıklama anında çağırdığı uç. Kodu yalnızca sonucu çözen
  // tarayıcı (aynı sessionId) alabilir.
  .post('/', limit(10), async (c) => {
    const dto = validate<{ resultId: string; sessionId: string }>(
      { resultId: required, sessionId: required },
      await readJson(c.req.raw),
    );
    return c.json(await createClaim(supabase(c.env), dto.resultId, dto.sessionId), 201);
  })
  .post('/redeem', limit(10), requireUser, async (c) => {
    const dto = validate<{ token: string }>({ token: required }, await readJson(c.req.raw));
    return c.json(await redeemClaim(supabase(c.env), c.var.user.id, dto.token), 201);
  });

// --- /devices ---
export const devicesRoutes = new Hono<AppEnv>()
  .post('/register', limit(10), requireUser, async (c) => {
    const dto = validate<{ resultId: string; fcmToken: string }>(
      { resultId: required, fcmToken: required },
      await readJson(c.req.raw),
    );
    await registerResultDevice(supabase(c.env), c.var.user.id, dto.resultId, dto.fcmToken);
    return c.body(null, 201);
  })
  // Kullanıcıya bağlı token; uygulama her açılışta çağırır (Android AuthViewModel).
  .post('/register-user', limit(10), requireUser, async (c) => {
    const dto = validate<{ fcmToken: string }>({ fcmToken: required }, await readJson(c.req.raw));
    await registerUserDevice(supabase(c.env), c.var.user.id, dto.fcmToken);
    return c.body(null, 201);
  });

// --- /comparisons ---
export const comparisonsRoutes = new Hono<AppEnv>()
  .post('/', limit(5), async (c) => {
    const dto = validate<CreateComparison>({ resultIdA: required, resultIdB: required }, await readJson(c.req.raw));
    const db = supabase(c.env);
    const row = await createComparison(db, dto);
    // Davet edeni (A) bilgilendir; B testi az önce kendisi bitirdi. Bildirim
    // cevabı bekletmez, Nest'teki `void push...` gibi arka planda gider.
    const token = await getResultDeviceToken(db, row.result_id_a);
    if (token) c.executionCtx.waitUntil(sendComparisonReady(c.env, token, row.id));
    return c.json(row, 201);
  })
  .get('/by-result/:resultId', async (c) =>
    jsonOrEmpty(c, await findComparisonByResult(supabase(c.env), c.req.param('resultId'))),
  )
  .get('/:id', async (c) => c.json(await findComparison(supabase(c.env), c.req.param('id'))));

// --- /predictions ---
// Yalnızca oturumlu mobil kullanıcı; tahmin sonucun sahibine bağlı.
export const predictionsRoutes = new Hono<AppEnv>()
  .post('/', limit(10), requireUser, async (c) => {
    const dto = validate<SavePrediction>(
      { resultId: required, dimensions: { type: 'object' } },
      await readJson(c.req.raw),
    );
    return c.json(await savePrediction(supabase(c.env), c.var.user.id, dto), 201);
  })
  .get('/by-result/:resultId', requireUser, async (c) =>
    jsonOrEmpty(c, await findMyPrediction(supabase(c.env), c.var.user.id, c.req.param('resultId'))),
  );
