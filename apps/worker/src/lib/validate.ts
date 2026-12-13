import { badRequest } from './http';

// Nest'teki DTO'ların (class-validator + ValidationPipe whitelist/transform)
// karşılığı. Mesajlar class-validator'ınkilerle aynı metinde ve sırada üretilir,
// böylece hatalı bir istek Render'daki API ile aynı 400 cevabını alır. Şemada
// olmayan alanlar atılır (whitelist).

export interface FieldSpec {
  // Tip kontrolü yoksa (DTO'da yalnızca @IsIn gibi kurallar varsa) boş bırakılır.
  type?: 'string' | 'int' | 'number' | 'boolean' | 'object' | 'iso8601';
  optional?: boolean;
  // DTO'daki alan başlangıç değeri (ör. page: number = 1); değer gelmezse kullanılır.
  default?: unknown;
  // @Type(() => Number): sorgu parametresi gibi metin gelen değeri sayıya çevirir.
  toNumber?: boolean;
  notEmpty?: boolean;
  minLength?: number;
  maxLength?: number;
  in?: readonly (string | number)[];
  matches?: RegExp;
  // @Matches(regex, { message }) gibi özel mesaj verilmişse.
  matchesMessage?: string;
  // @Length(min, max): tek kural, mesajı class-validator'ınki gibi duruma göre değişir.
  length?: [number, number];
  email?: boolean;
  min?: number;
  max?: number;
}

export type Schema = Record<string, FieldSpec>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// class-validator'ın IsISO8601'i gibi: tarih, isteğe bağlı saat ve saat dilimi.
const ISO8601 = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

// class-validator'ın Length kuralı: değer metin değilse ya da sınır dışındaysa
// tek mesaj üretir; hangisi olduğu değerin kendisine göre seçilir.
function lengthErrors(field: string, [min, max]: [number, number], value: unknown): string[] {
  if (typeof value === 'string' && value.length >= min && value.length <= max) return [];
  const length = (value as { length?: unknown } | null | undefined)?.length as number | undefined;
  if (!value || (length as number) < min) return [`${field} must be longer than or equal to ${min} characters`];
  if ((length as number) > max) return [`${field} must be shorter than or equal to ${max} characters`];
  return [`${field} must be longer than or equal to ${min} and shorter than or equal to ${max} characters`];
}

// IsISO8601({ strict: true }) gibi: 31 Nisan gibi takvimde olmayan günler
// reddedilir. Date.parse bunları sessizce sonraki aya kaydırıyor.
function isCalendarDate(value: string): boolean {
  if (Number.isNaN(Date.parse(value))) return false;
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function fieldErrors(field: string, spec: FieldSpec, value: unknown): string[] {
  const errors: string[] = [];
  const isStr = typeof value === 'string';
  if (spec.in && !spec.in.includes(value as string | number)) {
    errors.push(`${field} must be one of the following values: ${spec.in.join(', ')}`);
  }
  if (spec.matches && !(isStr && spec.matches.test(value))) {
    errors.push(spec.matchesMessage ?? `${field} must match ${spec.matches} regular expression`);
  }
  if (spec.length) errors.push(...lengthErrors(field, spec.length, value));
  if (spec.email && !(isStr && EMAIL.test(value))) errors.push(`${field} must be an email`);
  if (spec.max !== undefined && !(typeof value === 'number' && value <= spec.max)) {
    errors.push(`${field} must not be greater than ${spec.max}`);
  }
  if (spec.min !== undefined && !(typeof value === 'number' && value >= spec.min)) {
    errors.push(`${field} must not be less than ${spec.min}`);
  }
  if (spec.maxLength !== undefined && !(isStr && value.length <= spec.maxLength)) {
    errors.push(`${field} must be shorter than or equal to ${spec.maxLength} characters`);
  }
  if (spec.minLength !== undefined && !(isStr && value.length >= spec.minLength)) {
    errors.push(`${field} must be longer than or equal to ${spec.minLength} characters`);
  }
  if (spec.notEmpty && (value === undefined || value === null || value === '')) {
    errors.push(`${field} should not be empty`);
  }
  switch (spec.type) {
    case 'string':
      if (!isStr) errors.push(`${field} must be a string`);
      break;
    case 'int':
      if (!Number.isInteger(value)) errors.push(`${field} must be an integer number`);
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${field} must be a number conforming to the specified constraints`);
      }
      break;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${field} must be a boolean value`);
      break;
    case 'object':
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        errors.push(`${field} must be an object`);
      }
      break;
    case 'iso8601':
      if (!(isStr && ISO8601.test(value) && isCalendarDate(value))) {
        errors.push(`${field} must be a valid ISO 8601 date string`);
      }
      break;
  }
  return errors;
}

// Gövdeyi ya da sorguyu şemaya göre doğrular; geçerse yalnızca şemadaki
// alanları içeren yeni bir nesne döner, geçmezse Nest'teki gibi 400 fırlatır.
export function validate<T>(schema: Schema, input: unknown): T {
  const source = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const [field, spec] of Object.entries(schema)) {
    let value = source[field];
    if (spec.toNumber && typeof value === 'string') value = Number(value); // class-transformer gibi: '' de 0 olur
    if (spec.optional && (value === undefined || value === null)) {
      if (spec.default !== undefined) out[field] = spec.default;
      continue;
    }
    errors.push(...fieldErrors(field, spec, value));
    out[field] = value;
  }
  if (errors.length > 0) throw badRequest(errors);
  return out as T;
}

// İstek gövdesini JSON olarak okur; boş ya da bozuk gövde boş nesne sayılır ve
// doğrulamada eksik alan hatalarına düşer.
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}
