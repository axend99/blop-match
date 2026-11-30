import 'server-only';
import { render } from '@react-email/components';
import nodemailer, { type Transporter } from 'nodemailer';
import { createServiceClient } from '@/lib/supabase/service';
import { siteUrl } from '@/lib/site';

export type EmailKind = 'welcome' | 'new_match' | 'match_nudge' | 'review_open' | 'review_reminder' | 'waitlist' | 'final_call' | 'guess_alert' | 'v2_invite';

type SendEmailArgs = {
  participantId: string;
  kind: EmailKind;
  matchId?: string | null;
  to: string;
  subject: string;
  react: React.ReactElement;
};

// Deliverability: every message also goes as plain text and says how to stop receiving e-mails
// (List-Unsubscribe), as mail providers expect from senders of many similar messages.
export const UNSUBSCRIBE_HEADERS = { 'List-Unsubscribe': '<mailto:founders@meetblop.com?subject=unsubscribe>' };

// Plain-text version of an HTML e-mail: links kept as "text (url)", tags removed.
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, label: string) => {
      const text = label.replace(/<[^>]+>/g, '').trim();
      return href.startsWith('mailto:') || !text ? text : `${text} (${href})`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6])>/gi, '\n\n')
    .replace(/<\/(div|tr|li|table)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n\n')
    .trim();
}

export function emailConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.EMAIL_FROM && siteUrl(),
  );
}

// Any SMTP server works (Gmail with an app password today, a custom domain later).
// One transporter per server instance, reused across sends.
let transporter: Transporter | undefined;
function transport() {
  const port = Number(process.env.SMTP_PORT) || 465;
  return (transporter ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    // Fail fast instead of hanging past the function time limit.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 10_000,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  }));
}

// Sends at most once per (participant, kind, match): the email_log row is written first,
// so its unique constraint blocks duplicates even under concurrent calls. If the process
// dies between the insert and the send the email is lost; acceptable at this scale.
export async function sendEmail({ participantId, kind, matchId = null, to, subject, react }: SendEmailArgs): Promise<boolean> {
  if (!emailConfigured()) {
    console.warn(`[email] not configured, skipping ${kind} to participant ${participantId}`);
    return false;
  }

  const supabase = createServiceClient();
  // v1 participants (joined before v2) get no more e-mails, except the invitation to join v2.
  const { data: person } = await supabase.from('participants').select('cohort').eq('id', participantId).maybeSingle();
  if (!person || (person.cohort !== 'v2' && kind !== 'v2_invite')) return false;

  const { data: log, error: logError } = await supabase
    .from('email_log')
    .insert({ participant_id: participantId, kind, match_id: matchId })
    .select('id')
    .single();
  if (logError) {
    if (logError.code !== '23505') console.error('[email] log insert failed', logError);
    return false;
  }

  try {
    const html = await render(react);
    await transport().sendMail({ from: process.env.EMAIL_FROM, to, subject, html, text: htmlToText(html), headers: UNSUBSCRIBE_HEADERS });
    return true;
  } catch (error) {
    console.error(`[email] ${kind} send failed`, error);
    await supabase.from('email_log').delete().eq('id', log.id);
    return false;
  }
}

// An e-mail to someone who is not a participant (no email_log row). Never throws.
export async function sendOther(to: string[], subject: string, text: string, react?: React.ReactElement): Promise<boolean> {
  if (!emailConfigured() || to.length === 0) return false;
  try {
    const html = react ? await render(react) : undefined;
    await transport().sendMail({ from: process.env.EMAIL_FROM, to, subject, text, html });
    return true;
  } catch (err) {
    console.error('[email] send failed', err);
    return false;
  }
}

// One message with ready-made HTML (campaigns sent from /admin). Never throws.
export async function sendHtml(to: string, subject: string, html: string, text: string, replyTo?: string): Promise<boolean> {
  if (!emailConfigured()) return false;
  try {
    await transport().sendMail({ from: process.env.EMAIL_FROM, to, subject, html, text, replyTo, headers: UNSUBSCRIBE_HEADERS });
    return true;
  } catch (err) {
    console.error('[email] campaign send failed', err);
    return false;
  }
}

// Short notice to the team. Plain text, no personal data. Never throws.
export async function sendAdminNotice(to: string[], subject: string, text: string, react?: React.ReactElement): Promise<void> {
  await sendOther(to, subject, text, react);
}
