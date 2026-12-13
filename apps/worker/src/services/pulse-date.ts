// apps/api/src/pulse/pulse-date.util.ts'in karşılığı. Bütün kullanıcılar için
// tek saat dilimi; Worker UTC'de çalıştığı için gün İstanbul saatine göre
// hesaplanır. "YYYY-MM-DD" hem checkin_date kolonu hem de
// packages/shared pickPulseQuestion ile uyumlu.
export const APP_TIME_ZONE = 'Europe/Istanbul';

const dateParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function todayDateString(): string {
  return daysAgoDateString(0);
}

// Önce `now`ın İstanbul'daki takvim günü bulunur, gün aritmetiği UTC'de yapılır.
export function daysAgoDateString(days: number, now: Date = new Date()): string {
  const parts = dateParts.formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const date = new Date(Date.UTC(part('year'), part('month') - 1, part('day') - days));
  return date.toISOString().slice(0, 10);
}
