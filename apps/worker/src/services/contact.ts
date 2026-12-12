import type { SupabaseClient } from '@supabase/supabase-js';
import { internal } from '../lib/http';
import type { Platform } from './events';

// apps/api/src/contact'ın karşılığı. Admin'in mesaj listesi Faz 5'te eklenecek.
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
