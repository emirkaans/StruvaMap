import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

// apps/api/src/auth/security-answer.util.ts'in birebir kopyası. Kayıtlı
// hash'ler Node'un scrypt varsayılanlarıyla (N=16384, r=8, p=1) üretildi;
// Worker'da da aynı parametreler kullanılmalı, yoksa eski cevaplar doğrulanmaz.
function normalize(answer: string): string {
  return answer.trim().toLowerCase();
}

export function hashSecurityAnswer(answer: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(normalize(answer), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifySecurityAnswer(answer: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = scryptSync(normalize(answer), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}
