import 'server-only';
import { isE2eEmail } from '@/lib/e2eUsers';
import { analysisGroup, compatPoints, itemShares, matchScore } from '@/lib/matching';
import { matchingConfig, V1_ENDS_AT } from '@/lib/site';
import { guessCounts } from '@/lib/password';
import { getAdminVersion } from '@/lib/adminVersion';
import { filterAdminData, filterByVersion, type DataMode, type ReviewRow, type StudyVersion } from '@/lib/stats';
import { createServiceClient } from '@/lib/supabase/service';

// Loads whole tables for /admin, 1000 rows per page in a stable order (PostgREST limit).
// Any query error throws: the panel must never show zeros for missing data.
async function all<T>(table: string, columns: string, orderBy = 'id'): Promise<T[]> {
  const supabase = createServiceClient();
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select(columns).order(orderBy).range(from, from + 999);
    if (error) throw error;
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return rows;
  }
}

export type AdminParticipant = {
  id: string;
  name: string;
  email: string | null;
  whatsapp: string | null;
  instagram: string | null;
  city: string;
  lang: string;
  age: number | null;
  age_range: string;
  time_in_city: string;
  origin: string;
  gender: string | null;
  gender_estimate: string | null;
  interests: string[];
  other_text: Record<string, string>;
  talk_about: string | null;
  talk_about_code: string | null;
  active: boolean;
  pending_review: boolean;
  deleted_at: string | null;
  is_seed: boolean;
  created_at: string;
  cohort: string;
  match_lang: string | null;
  invited_by: string | null;
  invite_code: string | null;
  is_ghost: boolean;
  password: string | null;
  password_kind: string | null;
  nickname: string | null;
  leaderboard_show_name: boolean;
};

export type AdminExperience = {
  participant_id: string;
  likes_concept: boolean;
  best_for: string;
  personality: string;
  party_interest: string;
  whatsapp_group: string | null;
  game_fun_1_7: number | null;
  comment: string | null;
  created_at: string;
};

export type AdminMatch = {
  id: string;
  a_id: string;
  b_id: string;
  type: 'compatible' | 'control'; // group for the analysis (analysisGroup), not the stored one
  assigned_type: 'compatible' | 'control'; // type stored when the match was created
  points: number; // compatibility points: shared interests + 1 if ages are close
  score: number; // stored when the match was created
  match_score: number; // current match score (matchScore with today's profiles and shares)
  shared_items: string[];
  shared_count: number;
  shared_by_category: Record<string, number>;
  created_at: string;
};

export type AdminReview = Omit<ReviewRow, 'type' | 'shared_count' | 'shared_by_category' | 'shared_items' | 'age_range' | 'time_in_city' | 'origin' | 'city' | 'lang'> & {
  id: string;
  reviewer_id: string;
  who_first: string | null;
  comment: string | null;
  password_said: number | null;
  low_interest_reasons: string[] | null;
  created_at: string;
};

export type AdminFlag = {
  id: string;
  participant_id: string;
  match_id: string | null;
  field: string;
  text: string;
  status: 'flagged' | 'error';
  category: string | null;
  reason: string | null;
  created_at: string;
  resolved_at: string | null;
};

export type AdminClick = { match_id: string; participant_id: string; channel: string; created_at: string };

export type AdminReport = {
  id: string;
  match_id: string | null;
  reporter_id: string | null;
  reported_id: string | null;
  reason: string;
  details: string | null;
  created_at: string;
  resolved_at: string | null;
  resolution: string | null;
};

// `version`: v1 / v2 / both; defaults to the one chosen in /admin (cookie).
export async function loadAdminData(mode: DataMode, versionArg?: StudyVersion) {
  const version = versionArg ?? (await getAdminVersion());
  const [allParticipants, storedMatches, rawReviews, allFlags, allClicks, reports, waitlistClicks, waitlistSent, allGuesses, allExperiences] = await Promise.all([
    all<AdminParticipant>(
      'participants',
      'id, name, email, whatsapp, instagram, city, lang, age, age_range, time_in_city, origin, gender, gender_estimate, interests, other_text, talk_about, talk_about_code, active, pending_review, deleted_at, is_seed, created_at, cohort, match_lang, invited_by, invite_code, is_ghost, password, password_kind, nickname, leaderboard_show_name',
    ),
    all<Omit<AdminMatch, 'assigned_type' | 'points' | 'match_score'>>('matches', 'id, a_id, b_id, type, score, shared_items, shared_count, shared_by_category, created_at'),
    all<AdminReview>(
      'reviews',
      'id, match_id, reviewer_id, contacted, interest_1_7, who_first, comfort_1_7, why_not, talked, flow_1_7, common_ground_1_7, satisfaction_1_7, meet_again_1_7, met, ig_follow, likes_concept, best_for, party_interest, personality, comment, password_said, low_interest_reasons, next_step, created_at',
    ),
    all<AdminFlag>('content_flags', 'id, participant_id, match_id, field, text, status, category, reason, created_at, resolved_at'),
    all<AdminClick>('contact_clicks', 'match_id, participant_id, channel, created_at'),
    all<AdminReport>('reports', 'id, match_id, reporter_id, reported_id, reason, details, created_at, resolved_at, resolution'),
    all<{ participant_id: string | null; source: string }>('waitlist_clicks', 'id, participant_id, source'),
    all<{ participant_id: string; kind: string }>('email_log', 'id, participant_id, kind').then((rows) => rows.filter((r) => r.kind === 'waitlist')),
    all<{ match_id: string; guesser_id: string; attempt: number; guess: string; is_right: boolean | null; created_at: string }>(
      'password_guesses',
      'id, match_id, guesser_id, attempt, guess, is_right, created_at',
    ),
    all<AdminExperience>(
      'experience_reviews',
      'participant_id, likes_concept, best_for, personality, party_interest, whatsapp_group, game_fun_1_7, comment, created_at',
      'participant_id',
    ),
  ]);
  // Since 18/11/2026 the questions about the idea live in the experience review (once per person),
  // not in each match review: copied onto that person's reviews so the existing stats keep working.
  const experienceOf = new Map(allExperiences.map((e) => [e.participant_id, e]));
  const allReviews = rawReviews.map((r) => {
    const e = experienceOf.get(r.reviewer_id);
    return r.likes_concept != null || !e
      ? r
      : { ...r, likes_concept: e.likes_concept, best_for: e.best_for, personality: e.personality, party_interest: e.party_interest };
  });
  // Analysis group from the current rule (points include the age bonus), stored type kept apart.
  const ageOf = new Map(allParticipants.map((p) => [p.id, p.age]));
  const config = matchingConfig();
  // Current match score for every match (v1 ones too), as the matching computes it today.
  const shares = itemShares(allParticipants.filter((p) => !p.deleted_at));
  const scored = new Map(allParticipants.map((p) => [p.id, { interests: p.interests ?? [], talkAboutCode: p.talk_about_code }]));
  const noProfile = { interests: [], talkAboutCode: null };
  const allMatches = storedMatches.map((m): AdminMatch => {
    const points = compatPoints(m.shared_count, ageOf.get(m.a_id), ageOf.get(m.b_id));
    const match_score = Math.round(matchScore(scored.get(m.a_id) ?? noProfile, scored.get(m.b_id) ?? noProfile, shares) * 10) / 10;
    return { ...m, assigned_type: m.type, points, match_score, type: analysisGroup(m, [ageOf.get(m.a_id), ageOf.get(m.b_id)], config, V1_ENDS_AT) };
  });
  const seedCount = allParticipants.filter((p) => p.is_seed).length;
  const e2eCount = allParticipants.filter((p) => isE2eEmail(p.email)).length;
  // Whole base (not filtered): what waits for an admin in the Verificação tab.
  const pendingCount = allParticipants.filter((p) => p.pending_review && !p.deleted_at && !p.is_seed).length;
  const openReports = reports.filter((r) => !r.resolved_at).length;
  const allPeople = new Map(allParticipants.map((p) => [p.id, p]));
  const { participants, matches, reviews, flags, clicks } = filterByVersion(
    // Ghost accounts (team members looking at the participant side) only count in "Tudo".
    filterAdminData({ participants: mode === 'tudo' ? allParticipants : allParticipants.filter((p) => !p.is_ghost), matches: allMatches, reviews: allReviews, flags: allFlags, clicks: allClicks }, mode),
    version,
    V1_ENDS_AT,
  );

  const personById = new Map(participants.map((p) => [p.id, p]));
  const matchById = new Map(matches.map((m) => [m.id, m]));

  // Each review joined with its match and the profile of the person who answered.
  const rows: (ReviewRow & { review: AdminReview; assigned_type: AdminMatch['assigned_type'] })[] = reviews.flatMap((r) => {
    const m = matchById.get(r.match_id);
    const p = personById.get(r.reviewer_id);
    if (!m || !p) return [];
    return [
      {
        ...r,
        review: r,
        type: m.type,
        assigned_type: m.assigned_type,
        shared_count: m.shared_count,
        points: m.points,
        match_score: m.match_score,
        shared_by_category: m.shared_by_category,
        shared_items: m.shared_items,
        age_range: p.age_range,
        time_in_city: p.time_in_city,
        origin: p.origin,
        city: p.city,
        lang: p.lang,
      },
    ];
  });

  // v2 password game guesses in the current filter, right or wrong resolved (stored verdict first).
  const guesses = allGuesses
    .filter((g) => matchById.has(g.match_id))
    .sort((a, b) => a.attempt - b.attempt)
    .map((g) => {
      const m = matchById.get(g.match_id)!;
      const other = m.a_id === g.guesser_id ? m.b_id : m.a_id;
      return { ...g, right: guessCounts(g.is_right, g.guess, allPeople.get(other)?.password ?? null) };
    });

  // Channels each person tapped in each match, and their first tap: `${match}|${person}`.
  const tapped = new Map<string, string[]>();
  const firstTap = new Map<string, string>();
  for (const c of clicks) {
    const key = `${c.match_id}|${c.participant_id}`;
    tapped.set(key, [...(tapped.get(key) ?? []), c.channel]);
    if (!firstTap.has(key) || c.created_at < firstTap.get(key)!) firstTap.set(key, c.created_at);
  }

  return {
    version,
    shares, // share of people with each interest (rarity bonus of the match score)
    participants,
    matches,
    reviews,
    flags,
    clicks,
    guesses,
    experiences: allExperiences.filter((e) => personById.has(e.participant_id)),
    tapped,
    firstTap,
    rows,
    personById,
    matchById,
    seedCount,
    e2eCount,
    pendingCount,
    openReports,
    reports,
    allPeople,
    allFlags,
    // Waiting list (BLOP app), for the people in the current data filter.
    waitlist: (() => {
      const ids = new Set(participants.map((p) => p.id));
      const clicks = waitlistClicks.filter((c) => c.participant_id && ids.has(c.participant_id));
      return {
        invited: new Set(waitlistSent.filter((r) => ids.has(r.participant_id)).map((r) => r.participant_id)).size,
        fromEmail: clicks.filter((c) => c.source === 'email').length,
        fromButton: clicks.filter((c) => c.source === 'button').length,
        people: new Set(clicks.map((c) => c.participant_id)).size,
      };
    })(),
  };
}
