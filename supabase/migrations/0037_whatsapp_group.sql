-- The BLOP experience review asks if the person wants to join a WhatsApp group only for study
-- participants (to chat and plan meetups). null for reviews answered before the question existed.
alter table public.experience_reviews add column whatsapp_group text check (whatsapp_group in ('yes', 'maybe', 'no'));
