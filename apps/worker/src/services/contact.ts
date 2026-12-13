import type { SupabaseClient } from '@supabase/supabase-js';
import { internal, notFound } from '../lib/http';
import type { Platform } from './events';

// apps/api/src/contact'ın karşılığı: iletişim formu ve admin'in mesaj listesi.
// E-posta servisi yok; mesajlar veritabanına yazılır, admin panelinden okunur.

export const CONTACT_TOPICS = ['data_request', 'feedback', 'bug', 'other'] as const;
export type ContactTopic = (typeof CONTACT_TOPICS)[number];

export interface CreateContactMessage {
  topic: ContactTopic;
  message: string;
  replyEmail?: string;
  reference?: string;
  // Bot tuzağı: formda görünmeyen alan. Dolu gelirse mesaj sessizce yok sayılır.
  website?: string;
}

export async function createContactMessage(
  db: SupabaseClient,
  dto: CreateContactMessage,
  platform: Platform,
): Promise<void> {
  if (dto.website) return;
  const { error } = await db.from('contact_messages').insert({
    topic: dto.topic,
    message: dto.message.trim(),
    reply_email: dto.replyEmail?.trim() || null,
    reference: dto.reference?.trim() || null,
    platform,
  });
  if (error) throw internal(error.message);
}

export interface ContactListQuery {
  page: number;
  pageSize: number;
  status?: 'open' | 'handled' | 'all';
}

// Varsayılan görünüm açık (henüz ele alınmamış) mesajlar, en yeni önce.
export async function listContactMessages(db: SupabaseClient, query: ContactListQuery) {
  const start = (query.page - 1) * query.pageSize;
  let q = db
    .from('contact_messages')
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(start, start + query.pageSize - 1);
  if (query.status === 'open' || !query.status) q = q.is('handled_at', null);
  if (query.status === 'handled') q = q.not('handled_at', 'is', null);
  const { data, count, error } = await q;
  if (error) throw internal(error.message);
  return { rows: data ?? [], total: count ?? 0 };
}

export async function setContactHandled(db: SupabaseClient, id: string, handled: boolean) {
  const { data, error } = await db
    .from('contact_messages')
    .update({ handled_at: handled ? new Date().toISOString() : null })
    .eq('id', id)
    .select()
    .maybeSingle();
  if (error) throw internal(error.message);
  if (!data) throw notFound('Mesaj bulunamadı.');
  return data;
}
