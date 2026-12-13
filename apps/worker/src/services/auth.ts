import type { SupabaseClient } from '@supabase/supabase-js';
import { badRequest, conflict, internal, notFound, unauthorized } from '../lib/http';
import { hashSecurityAnswer, verifySecurityAnswer } from './security-answer';

// apps/api/src/auth/auth.controller.ts'in karşılığı: kullanıcı adı ve şifreyle
// mobil hesap, anonim hesabı yükseltme, güvenlik sorusuyla şifre sıfırlama,
// kullanıcı adı değişimi ve hesap silme.

export const USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,20}$/;
export const USERNAME_MESSAGE = 'Kullanıcı adı 3-20 karakter olmalı, sadece harf/rakam/._- içerebilir.';

// Supabase Auth e-posta ister; kullanıcı adı bu sabit alan adıyla sentetik
// bir e-postaya çevrilir (bkz. Android UsernameUtil.kt).
const SYNTHETIC_EMAIL_DOMAIN = 'users.struvamap.internal';

export function usernameToEmail(username: string): string {
  return `${username.toLowerCase()}@${SYNTHETIC_EMAIL_DOMAIN}`;
}

export interface Register {
  username: string;
  password: string;
  securityQuestion?: string;
  securityAnswer?: string;
}

export interface ResetPassword {
  username: string;
  securityAnswer: string;
  newPassword: string;
}

function assertSecurityPair(dto: Register): void {
  if ((dto.securityQuestion == null) !== (dto.securityAnswer == null)) {
    throw badRequest('Güvenlik sorusu ve cevabı birlikte gönderilmeli.');
  }
}

async function assertUsernameFree(db: SupabaseClient, username: string, ownId?: string): Promise<void> {
  const { data: existing } = await db.from('profiles').select('id').eq('username', username).maybeSingle();
  if (existing && existing.id !== ownId) throw conflict('Bu kullanıcı adı zaten alınmış.');
}

// Oturum bu uçtan dönmez: istemci kayıttan sonra aynı sentetik e-postayla
// kendi Supabase SDK'sından giriş yapar.
export async function register(db: SupabaseClient, dto: Register): Promise<{ id: string; username: string }> {
  const username = dto.username.toLowerCase();
  assertSecurityPair(dto);
  await assertUsernameFree(db, username);

  const { data: created, error: createError } = await db.auth.admin.createUser({
    email: usernameToEmail(username),
    password: dto.password,
    email_confirm: true,
    user_metadata: { username },
  });
  if (createError || !created.user) throw badRequest(createError?.message ?? 'Kayıt oluşturulamadı.');

  const { error: profileError } = await db.from('profiles').insert({
    id: created.user.id,
    username,
    security_question: dto.securityQuestion ?? null,
    security_answer_hash: dto.securityAnswer ? hashSecurityAnswer(dto.securityAnswer) : null,
  });
  if (profileError) {
    await db.auth.admin.deleteUser(created.user.id);
    throw internal('Kayıt tamamlanamadı, tekrar deneyin.');
  }
  return { id: created.user.id, username };
}

// Anonim hesabı yerinde gerçek hesaba çevirir: aynı user_id kalır, sonuçlara
// ve nabız eşleşmelerine dokunulmaz. Admin API ile e-posta anında onaylanır
// (istemcinin updateUser'ı onay bekleyen bir değişiklik bırakırdı).
export async function completeProfile(
  db: SupabaseClient,
  userId: string,
  dto: Register,
): Promise<{ id: string; username: string }> {
  const username = dto.username.toLowerCase();
  assertSecurityPair(dto);
  await assertUsernameFree(db, username);

  const { error: authError } = await db.auth.admin.updateUserById(userId, {
    email: usernameToEmail(username),
    password: dto.password,
    email_confirm: true,
    user_metadata: { username },
  });
  if (authError) throw badRequest(authError.message);

  // Anonim kullanıcının profiles satırı yoktu; upsert "zaten var"ı da tolere eder.
  const { error: profileError } = await db.from('profiles').upsert({
    id: userId,
    username,
    security_question: dto.securityQuestion ?? null,
    security_answer_hash: dto.securityAnswer ? hashSecurityAnswer(dto.securityAnswer) : null,
  });
  if (profileError) throw internal('Profil tamamlanamadı, tekrar deneyin.');
  return { id: userId, username };
}

export async function getSecurityQuestion(db: SupabaseClient, username?: string): Promise<{ question: string }> {
  if (!username) throw badRequest('Kullanıcı adı gerekli.');
  const { data } = await db
    .from('profiles')
    .select('security_question')
    .eq('username', username.toLowerCase())
    .maybeSingle();
  if (!data?.security_question) throw notFound('Bu kullanıcı adı için güvenlik sorusu tanımlı değil.');
  return { question: data.security_question as string };
}

export async function resetPassword(db: SupabaseClient, dto: ResetPassword): Promise<{ ok: true }> {
  const { data: profile } = await db
    .from('profiles')
    .select('id, security_answer_hash')
    .eq('username', dto.username.toLowerCase())
    .maybeSingle();
  if (!profile?.security_answer_hash || !verifySecurityAnswer(dto.securityAnswer, profile.security_answer_hash)) {
    throw unauthorized('Kullanıcı adı veya güvenlik cevabı hatalı.');
  }
  const { error } = await db.auth.admin.updateUserById(profile.id, { password: dto.newPassword });
  if (error) throw internal(error.message);
  return { ok: true };
}

// profiles.username ile auth kaydının sentetik e-postası birlikte güncellenir.
export async function changeUsername(
  db: SupabaseClient,
  userId: string,
  newUsernameRaw: string,
): Promise<{ username: string }> {
  const newUsername = newUsernameRaw.toLowerCase();
  await assertUsernameFree(db, newUsername, userId);

  const { error: authError } = await db.auth.admin.updateUserById(userId, {
    email: usernameToEmail(newUsername),
    email_confirm: true,
    user_metadata: { username: newUsername },
  });
  if (authError) throw internal(authError.message);

  const { error: profileError } = await db.from('profiles').update({ username: newUsername }).eq('id', userId);
  if (profileError) throw internal(profileError.message);
  return { username: newUsername };
}

// Hesaba bağlı her şey kalıcı olarak silinir. Kıyaslamaların sonuçlara FK'sı
// cascade değil, önce onlar silinir; geri kalanı auth.users silinince cascade
// ile gider (bkz. supabase/schema.sql).
export async function deleteAccount(db: SupabaseClient, userId: string): Promise<{ ok: true }> {
  const { data: ownResults, error: listError } = await db.from('results').select('id').eq('user_id', userId);
  if (listError) throw internal(listError.message);

  const ids = (ownResults ?? []).map((r: { id: string }) => r.id);
  if (ids.length > 0) {
    const list = ids.join(',');
    const { error: comparisonError } = await db
      .from('comparisons')
      .delete()
      .or(`result_id_a.in.(${list}),result_id_b.in.(${list})`);
    if (comparisonError) throw internal(comparisonError.message);

    const { error: resultError } = await db.from('results').delete().eq('user_id', userId);
    if (resultError) throw internal(resultError.message);
  }

  const { error } = await db.auth.admin.deleteUser(userId);
  if (error) throw internal(error.message);
  return { ok: true };
}
