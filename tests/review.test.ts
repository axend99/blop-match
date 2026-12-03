import { describe, expect, it } from 'vitest';
import { dueNudges, dueReminders, dueReviewRequests, spacedFromNudge, validateExperience, validateReview, type DueParticipant } from '@/lib/review';
import { reviewDueAt, reviewOpensAt } from '@/lib/site';

const TALKED = {
  contacted: true,
  interest_1_7: 6,
  who_first: 'me',
  comfort_1_7: 5,
  talked: true,
  flow_1_7: 6,
  common_ground_1_7: 7,
  satisfaction_1_7: 6,
  meet_again_1_7: 5,
  met: 'planned',
  comment: '  Great chat  ',
};

describe('validateReview', () => {
  it('accepts the full "talked" branch and trims the comment', () => {
    const result = validateReview(TALKED);
    expect(result).toEqual({
      ok: true,
      data: { ...TALKED, why_not: null, ig_follow: null, comment: 'Great chat', low_interest_reasons: null },
    });
  });

  it('accepts contacted without a real conversation and clears the talked questions', () => {
    const result = validateReview({ ...TALKED, talked: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({
      talked: false,
      flow_1_7: null,
      common_ground_1_7: null,
      satisfaction_1_7: null,
      meet_again_1_7: null,
      met: null,
    });
  });

  it('accepts not contacted and drops answers from hidden branches', () => {
    const result = validateReview({ ...TALKED, contacted: false, why_not: 'shy', comment: '' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      contacted: false,
      interest_1_7: 6,
      who_first: null,
      comfort_1_7: null,
      why_not: 'shy',
      talked: null,
      flow_1_7: null,
      common_ground_1_7: null,
      satisfaction_1_7: null,
      meet_again_1_7: null,
      met: null,
      ig_follow: null,
      comment: null,
      low_interest_reasons: null,
    });
  });

  it('requires the questions shown in each branch', () => {
    const idea = { likes_concept: true, best_for: 'friendship', party_interest: 'yes', personality: 'both' };
    const notContacted = validateReview({ contacted: false, interest_1_7: 3, ...idea });
    expect(notContacted.ok || notContacted.errors).toEqual({ why_not: 'required' });

    const contacted = validateReview({ contacted: true, interest_1_7: 3, ...idea });
    expect(contacted.ok || contacted.errors).toEqual({ who_first: 'required', comfort_1_7: 'required', talked: 'required' });

    const talked = validateReview({ ...TALKED, flow_1_7: undefined, met: undefined });
    expect(talked.ok || talked.errors).toEqual({ flow_1_7: 'required', met: 'required' });

    const empty = validateReview({});
    expect(empty.ok || empty.errors).toEqual({ contacted: 'required', interest_1_7: 'required' });
  });

  it('rejects scales outside 1–7 and invalid options', () => {
    for (const bad of [0, 8, 3.5, '5', null]) {
      expect(validateReview({ ...TALKED, satisfaction_1_7: bad }).ok).toBe(false);
    }
    expect(validateReview({ ...TALKED, who_first: 'both' }).ok).toBe(false);
    expect(validateReview({ ...TALKED, met: 'maybe' }).ok).toBe(false);
    expect(validateReview({ contacted: false, interest_1_7: 2, why_not: 'busy' }).ok).toBe(false);
  });

  it('only accepts real booleans', () => {
    const result = validateReview({ ...TALKED, contacted: 'false' });
    expect(result.ok || result.errors).toMatchObject({ contacted: 'required' });
    expect(validateReview({ ...TALKED, talked: 'true' }).ok).toBe(false);
  });

  it('never passes extra keys through', () => {
    const result = validateReview({ ...TALKED, reviewer_id: 'x', match_id: 'y', next_step: true, id: 'z' });
    expect(result).toEqual(validateReview(TALKED));
  });

  it('limits the comment length', () => {
    const result = validateReview({ ...TALKED, comment: 'x'.repeat(1001) });
    expect(result.ok || result.errors).toEqual({ comment: 'tooLong' });
  });
});

describe('review email selection', () => {
  const now = new Date('2026-10-25T09:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
  const person = (id: string, patch: Partial<DueParticipant> = {}): [string, DueParticipant] => [
    id,
    { id, active: true, deleted: false, hasEmail: true, ...patch },
  ];
  const participants = new Map([person('a'), person('b'), person('c', { active: false }), person('d', { deleted: true, hasEmail: false })]);

  it('requests reviews for matches at least the delay old, once per person', () => {
    const matches = [
      { id: 'm1', aId: 'a', bId: 'b', createdAt: daysAgo(3) },
      { id: 'm2', aId: 'a', bId: 'b', createdAt: daysAgo(2) },
    ];
    const due = dueReviewRequests({ matches, requests: [], reviewKeys: new Set(), participants, now, delayDays: 3 });
    expect(due).toEqual([
      { matchId: 'm1', participantId: 'a' },
      { matchId: 'm1', participantId: 'b' },
    ]);
    const requests = [{ matchId: 'm1', participantId: 'a', requestedAt: daysAgo(0), remindedAt: null }];
    expect(
      dueReviewRequests({ matches, requests, reviewKeys: new Set(['m1|b']), participants, now, delayDays: 3 }),
    ).toEqual([]);
  });

  it('nudges both sides from day 1 until the review request is due, once, never without the partner', () => {
    const base = {
      nudged: new Set<string>(),
      requests: [],
      reported: new Set<string>(),
      reviewKeys: new Set<string>(),
      participants,
      now,
      nudgeDays: 1,
      reviewDelayDays: 2,
    };
    const matches = [
      { id: 'young', aId: 'a', bId: 'b', createdAt: daysAgo(0.5) }, // too early
      { id: 'm1', aId: 'a', bId: 'b', createdAt: daysAgo(1) },
      { id: 'm2', aId: 'a', bId: 'b', createdAt: daysAgo(1.9) },
      { id: 'old', aId: 'a', bId: 'b', createdAt: daysAgo(2) }, // review request due instead
      { id: 'left', aId: 'a', bId: 'c', createdAt: daysAgo(1) }, // partner left; c gets nothing either
    ];
    expect(dueNudges({ ...base, matches })).toEqual([
      { matchId: 'm1', participantId: 'a' },
      { matchId: 'm1', participantId: 'b' },
      { matchId: 'm2', participantId: 'a' },
      { matchId: 'm2', participantId: 'b' },
    ]);
    expect(dueNudges({ ...base, matches, nudged: new Set(['m1|a', 'm2|a']), reviewKeys: new Set(['m1|b']) })).toEqual([
      { matchId: 'm2', participantId: 'b' },
    ]);
  });

  it('skips nudges when the review was already requested, the match was reported or the partner is on hold', () => {
    const base = { nudged: new Set<string>(), reviewKeys: new Set<string>(), now, nudgeDays: 1, reviewDelayDays: 2 };
    const matches = [
      { id: 'm1', aId: 'a', bId: 'b', createdAt: daysAgo(1) },
      { id: 'm2', aId: 'a', bId: 'b', createdAt: daysAgo(1) },
      { id: 'm3', aId: 'a', bId: 'e', createdAt: daysAgo(1) },
    ];
    const withHeld = new Map([...participants, person('e', { held: true })]);
    const requests = [{ matchId: 'm1', participantId: 'a', requestedAt: daysAgo(0), remindedAt: null }];
    expect(dueNudges({ ...base, matches, participants: withHeld, requests, reported: new Set(['m2']) })).toEqual([
      { matchId: 'm1', participantId: 'b' },
    ]);
  });

  it('with REVIEW_DELAY_DAYS=0 every match is due right away', () => {
    const matches = [{ id: 'm1', aId: 'a', bId: 'b', createdAt: now.toISOString() }];
    expect(dueReviewRequests({ matches, requests: [], reviewKeys: new Set(), participants, now, delayDays: 0 })).toHaveLength(2);
  });

  it('skips people who left, were anonymised or have no email', () => {
    const matches = [{ id: 'm1', aId: 'c', bId: 'd', createdAt: daysAgo(5) }];
    expect(dueReviewRequests({ matches, requests: [], reviewKeys: new Set(), participants, now, delayDays: 3 })).toEqual([]);
  });

  it('sends a single reminder after the delay, only without a review', () => {
    const requests = [
      { matchId: 'm1', participantId: 'a', requestedAt: daysAgo(2), remindedAt: null },
      { matchId: 'm1', participantId: 'b', requestedAt: daysAgo(2), remindedAt: null },
      { matchId: 'm2', participantId: 'a', requestedAt: daysAgo(1), remindedAt: null },
      { matchId: 'm3', participantId: 'a', requestedAt: daysAgo(5), remindedAt: daysAgo(3) },
      { matchId: 'm4', participantId: 'c', requestedAt: daysAgo(5), remindedAt: null },
    ];
    const due = dueReminders({ requests, reviewKeys: new Set(['m1|b']), participants, now, reminderDays: 2 });
    expect(due).toEqual([{ matchId: 'm1', participantId: 'a' }]);
    expect(dueReminders({ requests, reviewKeys: new Set(), participants, now, reminderDays: 0 })).toHaveLength(3);
  });
});

describe('one hour of slack for the hourly cron window', () => {
  const now = new Date('2026-10-25T09:05:00Z');
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  const participants = new Map<string, DueParticipant>([
    ['a', { id: 'a', active: true, deleted: false, hasEmail: true }],
  ]);
  const DAY_MIN = 24 * 60;

  it('requests a review up to an hour early, not more', () => {
    const match = (createdAt: string) => [{ id: 'm', aId: 'a', bId: 'x', createdAt }];
    const due = (createdAt: string) =>
      dueReviewRequests({ matches: match(createdAt), requests: [], reviewKeys: new Set(), participants, now, delayDays: 3 });
    expect(due(minutesAgo(3 * DAY_MIN - 59))).toHaveLength(1);
    expect(due(minutesAgo(3 * DAY_MIN - 61))).toHaveLength(0);
  });

  it('reminds up to an hour early, not more', () => {
    const due = (requestedAt: string) =>
      dueReminders({ requests: [{ matchId: 'm', participantId: 'a', requestedAt, remindedAt: null }], reviewKeys: new Set(), participants, now, reminderDays: 2 });
    expect(due(minutesAgo(2 * DAY_MIN - 59))).toHaveLength(1);
    expect(due(minutesAgo(2 * DAY_MIN - 61))).toHaveLength(0);
  });

  it('the review is due with the same slack as the e-mail, never before the match', () => {
    const created = '2026-10-20T10:00:00Z';
    expect(reviewDueAt(created).toISOString()).toBe('2026-10-22T09:00:00.000Z'); // default: 2 days
    process.env.REVIEW_DELAY_DAYS = '0';
    expect(reviewDueAt(created).toISOString()).toBe('2026-10-20T10:00:00.000Z');
    delete process.env.REVIEW_DELAY_DAYS;
  });

  it('opens the review right away (the page asks to contact the person first)', () => {
    expect(reviewOpensAt('2026-11-20T10:00:00Z').toISOString()).toBe('2026-11-20T10:00:00.000Z');
  });

  it('caps v1 matches at the end of v1, but not v2 matches', () => {
    expect(reviewDueAt('2026-11-02T12:00:00Z').toISOString()).toBe('2026-11-03T09:00:00.000Z');
    expect(reviewDueAt('2026-11-20T10:00:00Z').toISOString()).toBe('2026-11-22T09:00:00.000Z');
  });
});

describe('why a match seemed less interesting', () => {
  it('keeps known reasons only for a rating of 1 to 3', () => {
    const low = validateReview({ ...TALKED, interest_1_7: 2, low_interest_reasons: ['age', 'nonsense', 'profile'] });
    expect(low.ok && low.data.low_interest_reasons).toEqual(['age', 'profile']);
    const high = validateReview({ ...TALKED, interest_1_7: 5, low_interest_reasons: ['age'] });
    expect(high.ok && high.data.low_interest_reasons).toBe(null);
    const none = validateReview({ ...TALKED, interest_1_7: 1, low_interest_reasons: [] });
    expect(none.ok && none.data.low_interest_reasons).toBe(null);
  });
});

describe('Instagram question', () => {
  it('is required only when asked, and dropped otherwise', () => {
    const missing = validateReview(TALKED, { askInstagram: true });
    expect(missing.ok || missing.errors.ig_follow).toBe('required');
    const asked = validateReview({ ...TALKED, ig_follow: 'both' }, { askInstagram: true });
    expect(asked.ok && asked.data.ig_follow).toBe('both');
    const notAsked = validateReview({ ...TALKED, ig_follow: 'both' });
    expect(notAsked.ok && notAsked.data.ig_follow).toBeNull();
    const bad = validateReview({ ...TALKED, ig_follow: 'maybe' }, { askInstagram: true });
    expect(bad.ok).toBe(false);
  });
});

describe('validateExperience', () => {
  const IDEA = { likes_concept: true, best_for: 'friendship', personality: 'both', party_interest: 'yes', whatsapp_group: 'maybe' };

  it('requires the four questions about the idea; game and comment are optional', () => {
    const empty = validateExperience({});
    expect(empty.ok || empty.errors).toEqual({ likes_concept: 'required', best_for: 'required', personality: 'required', party_interest: 'required', whatsapp_group: 'required' });
    const ok = validateExperience({ ...IDEA, game_fun_1_7: 6, comment: '  nice ' }, { askGame: true });
    expect(ok.ok && ok.data).toEqual({ ...IDEA, game_fun_1_7: 6, comment: 'nice' });
    expect(validateExperience({ ...IDEA, best_for: 'work' }).ok).toBe(false);
  });

  it('drops the game rating outside v2', () => {
    const r = validateExperience({ ...IDEA, game_fun_1_7: 6 });
    expect(r.ok && r.data.game_fun_1_7).toBe(null);
  });
});

describe('spacedFromNudge', () => {
  it('holds a review request until 20 h after the nudge for the same match and person', () => {
    const now = new Date('2026-10-26T15:46:00Z');
    const due = [
      { matchId: 'm1', participantId: 'a' }, // nudged this morning: wait
      { matchId: 'm2', participantId: 'a' }, // nudged yesterday: send
      { matchId: 'm3', participantId: 'a' }, // never nudged: send
    ];
    const nudgedAt = new Map([
      ['m1|a', '2026-10-26T09:16:00Z'],
      ['m2|a', '2026-10-25T09:16:00Z'],
    ]);
    expect(spacedFromNudge(due, nudgedAt, now)).toEqual([due[1], due[2]]);
  });
});
