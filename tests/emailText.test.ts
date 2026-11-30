import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }));
import { htmlToText } from '@/lib/email';

describe('htmlToText', () => {
  it('keeps the words and links, drops tags and styles', () => {
    const html = '<html><head><style>p{color:red}</style></head><body><p>Hi Ana,</p><p>You have a <b>new</b> match &amp; more.</p><a href="https://match.meetblop.com/me">See my match</a><a href="mailto:x@y.z">Write</a></body></html>';
    expect(htmlToText(html)).toBe('Hi Ana,\n\nYou have a new match & more.\n\nSee my match (https://match.meetblop.com/me)Write');
  });
});
