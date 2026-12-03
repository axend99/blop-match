import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { openReview, setGhost } from '@/app/admin/actions';
import AdminNav from '@/components/admin/AdminNav';
import BanForm from '@/components/admin/BanForm';
import { isAdmin, isAdminEmail } from '@/lib/admin';
import { ghostLinkToken, tokenUsable } from '@/lib/adminSession';
import { loadAdminData, type AdminParticipant, type AdminReview } from '@/lib/adminData';
import { interestLabel } from '@/lib/i18n';
import pt from '@/lib/i18n/pt';
import { nicknameLabel } from '@/lib/game';
import { reviewDueAt } from '@/lib/site';
import { createServiceClient } from '@/lib/supabase/service';
import { dataMode, participantMatches, type DataMode } from '@/lib/stats';

// Who the participants are and each one's matches (admin, in Portuguese).
export const dynamic = 'force-dynamic';
export const maxDuration = 60; // "Abrir avaliação agora" sends e-mails
export const metadata: Metadata = { title: 'BLOP Match · Participantes', robots: { index: false, follow: false } };

const when = (iso: string) => new Date(iso).toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon', dateStyle: 'short', timeStyle: 'short' });
const LANG: Record<string, string> = { en: 'Inglês', pt: 'Português' };
const CHANNEL: Record<string, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram' };

function state(p: AdminParticipant) {
  if (p.deleted_at) return ['anonimizado', 'bg-midnight/10'];
  if (p.is_seed) return ['seed', 'bg-lime/60'];
  if (p.pending_review) return ['pendente', 'bg-pink/70'];
  return p.active ? ['ativo', 'bg-violet/15'] : ['inativo', 'bg-pink/50'];
}

function reviewText(r: AdminReview | null) {
  if (!r) return 'sem review';
  if (!r.contacted) return `não contactou (${pt.review.whyNotOptions[r.why_not as keyof typeof pt.review.whyNotOptions] ?? r.why_not})`;
  const said = r.password_said === null ? '' : ` · disse a password ${r.password_said === 3 ? '3+' : r.password_said}×`;
  if (!r.talked) return `contactou, sem conversa${said}`;
  return `conversou · satisfação ${r.satisfaction_1_7}/7${r.met ? ` · encontro: ${pt.review.metOptions[r.met as keyof typeof pt.review.metOptions]}` : ''}${said}`;
}

// v2 password game: one person's guesses in one match.
function guessText(gs: { guess: string; right: boolean }[]) {
  return gs.length ? ` · palpites: ${gs.map((g) => `“${g.guess}” ${g.right ? '✅' : '❌'}`).join(', ')}` : '';
}

export default async function ParticipantsPage({ searchParams }: { searchParams: Promise<{ dados?: string; q?: string }> }) {
  if (!(await isAdmin())) notFound();
  const { dados, q = '' } = await searchParams;
  const mode = dataMode(dados);
  const notice = (await cookies()).get('admin_notice')?.value;
  const { version, participants, matches, reviews, clicks, guesses, personById, seedCount, e2eCount, pendingCount, openReports } = await loadAdminData(mode);

  // Ghost accounts are hidden from the list outside "Tudo": their fixed sign-in links go on top.
  const accessToken = process.env.ADMIN_ACCESS_TOKEN;
  const { data: ghosts } = tokenUsable(accessToken)
    ? await createServiceClient().from('participants').select('id, name').eq('is_ghost', true).is('deleted_at', null)
    : { data: [] };
  const query = q.trim().toLowerCase();
  const shown = participants
    .filter((p) => !query || p.name.toLowerCase().includes(query) || (p.email ?? '').toLowerCase().includes(query))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const byPerson = participantMatches({ matches, reviews, clicks });
  const href = (params: { dados?: DataMode; q?: string }) =>
    `/admin/participantes?${new URLSearchParams({ dados: params.dados ?? mode, ...((params.q ?? q) ? { q: params.q ?? q } : {}) })}`;

  return (
    // Wider than the participant layout on desktop.
    <div className="relative left-1/2 w-[calc(100vw-2rem)] max-w-6xl -translate-x-1/2 space-y-6 text-midnight">
      <AdminNav version={version} tab="participantes" mode={mode} href={(dados) => href({ dados })} seedCount={seedCount} e2eCount={e2eCount} toReview={pendingCount + openReports} />

      {notice && <p className="rounded-2xl bg-lime/60 p-3 text-sm font-medium">{notice}</p>}

      {(ghosts ?? []).length > 0 && (
        <div className="space-y-1 rounded-2xl bg-white p-4 text-sm">
          <p className="font-semibold">👻 Contas fantasma: link fixo para entrar (partilha só com a equipa)</p>
          {(ghosts ?? []).map((g) => {
            const path = `/fantasma/${ghostLinkToken(g.id, accessToken!)}`;
            return (
              <p key={g.id} className="break-all">
                <span className="text-midnight/60">{g.name}: </span>
                <a className="font-medium text-violet underline" href={path}>
                  https://match.meetblop.com{path}
                </a>
              </p>
            );
          })}
        </div>
      )}

      <form action="/admin/participantes" className="flex gap-2">
        <input type="hidden" name="dados" value={mode} />
        <input
          name="q"
          defaultValue={q}
          placeholder="Procurar por nome ou e-mail"
          className="min-w-0 flex-1 rounded-full border border-midnight/15 bg-white px-4 py-2"
        />
        <button className="rounded-full bg-violet px-4 py-2 font-semibold text-white">Procurar</button>
      </form>
      <p className="text-sm text-midnight/60">
        {shown.length} {shown.length === 1 ? 'participante' : 'participantes'} · toque numa pessoa para ver o perfil e os matches.
      </p>

      <ul className="space-y-2">
        {shown.map((p) => {
          const [label, badge] = state(p);
          const own = byPerson.get(p.id) ?? [];
          return (
            <li key={p.id} id={`p-${p.id}`} className="scroll-mt-4 rounded-2xl bg-white">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 p-4">
                  <span className="font-semibold">{p.name}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${badge}`}>{label}</span>
                  <span className="text-sm text-midnight/60">
                    {own.length} {own.length === 1 ? 'match' : 'matches'} · {p.city} · {when(p.created_at)}
                  </span>
                </summary>
                <div className="space-y-4 border-t border-midnight/10 p-4 text-sm">
                  <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2 [&>div]:min-w-0">
                    {[
                      ['E-mail', p.email ?? '—'],
                      ['WhatsApp', p.whatsapp ?? '—'],
                      ['Instagram', p.instagram ? `@${p.instagram}` : '—'],
                      ['Idade', p.age ? `${p.age} (${p.age_range})` : (pt.join.ageOptions[p.age_range as keyof typeof pt.join.ageOptions] ?? p.age_range)],
                      ['Tempo na cidade', pt.join.timeInCityOptions[p.time_in_city as keyof typeof pt.join.timeInCityOptions] ?? p.time_in_city],
                      ['Origem', pt.join.originOptions[p.origin as keyof typeof pt.join.originOptions] ?? p.origin],
                      ['Idioma', LANG[p.lang] ?? p.lang],
                      ...(p.invited_by ? [['Convidado por', personById.get(p.invited_by)?.name ?? '—'] as [string, string]] : []),
                      ['Versão', p.cohort === 'v2' ? `V2 · password: ${p.password ?? 'ainda não escolheu'}${p.password_kind ? ` (${pt.password.kinds[p.password_kind] ?? p.password_kind})` : ''} · ranking: ${p.leaderboard_show_name ? 'nome' : nicknameLabel(p.nickname, pt.game)}` : 'V1'],
                      ['Quer falar sobre', p.talk_about_code ? interestLabel(p.talk_about_code, 'pt') : (p.talk_about ?? '—')],
                    ].map(([k, v]) => (
                      <div key={k} className="break-words">
                        <dt className="inline text-midnight/60">{k}: </dt>
                        <dd className="inline">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="break-words">
                    <span className="text-midnight/60">Interesses: </span>
                    {p.interests.map((code) => interestLabel(code, 'pt')).join(' · ')}
                    {Object.values(p.other_text ?? {}).length > 0 && (
                      <span className="text-midnight/60"> · Outro: {Object.values(p.other_text).join(' · ')}</span>
                    )}
                  </p>

                  {!p.is_seed && !p.deleted_at && (
                    <form action={setGhost} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="participantId" value={p.id} />
                      <input type="hidden" name="on" value={p.is_ghost ? '0' : '1'} />
                      <span className="text-midnight/60">{p.is_ghost ? '👻 Conta fantasma (sem matches nem ranking).' : 'Conta normal.'}</span>
                      <button className="rounded-full border border-midnight/20 px-3 py-1 text-xs font-semibold">
                        {p.is_ghost ? 'Desligar fantasma' : 'Tornar fantasma'}
                      </button>
                    </form>
                  )}
                  {!p.is_seed && !p.deleted_at && p.email && !isAdminEmail(p.email) && <BanForm participantId={p.id} name={p.name} />}

                  <div className="space-y-2">
                    <h3 className="font-semibold">Matches</h3>
                    {own.length === 0 && <p className="text-midnight/60">Ainda sem matches.</p>}
                    {own.map(({ match, other, mine, theirs, myTaps, theirTaps }) => {
                      const o = personById.get(other);
                      return (
                        <div key={match.id} className="space-y-1 rounded-xl bg-paper p-3">
                          <p className="flex flex-wrap items-center gap-x-2">
                            <a href={`#p-${other}`} className="font-semibold text-violet underline">
                              {o?.name ?? '—'}
                            </a>
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-semibold ${match.type === 'compatible' ? 'bg-lime' : 'bg-pink/60'}`}
                            >
                              {match.type === 'compatible' ? 'compatível' : 'controlo'}
                            </span>
                            <span className="text-midnight/60">score {match.match_score} · {when(match.created_at)}</span>
                          </p>
                          {(!mine || !theirs) &&
                            !p.is_seed &&
                            (reviewDueAt(match.created_at) > new Date() ? (
                              <form action={openReview}>
                                <input type="hidden" name="matchId" value={match.id} />
                                <button className="rounded-full border border-violet px-3 py-1 text-xs font-semibold text-violet">
                                  Abrir avaliação agora e enviar o e-mail
                                </button>
                              </form>
                            ) : (
                              <p className="text-xs text-midnight/60">Avaliação aberta.</p>
                            ))}
                          <p className="break-words">
                            <span className="text-midnight/60">Em comum ({match.shared_count}): </span>
                            {match.shared_items.map((code) => interestLabel(code, 'pt')).join(' · ') || '—'}
                          </p>
                          <p>
                            <span className="text-midnight/60">Review de {p.name}: </span>
                            {reviewText(mine)}
                            {guessText(guesses.filter((g) => g.match_id === match.id && g.guesser_id === p.id))}
                            <span className="text-midnight/60"> · tocou: {myTaps.map((c) => CHANNEL[c] ?? c).join(', ') || 'não'}</span>
                          </p>
                          <p>
                            <span className="text-midnight/60">Review de {o?.name ?? 'outra pessoa'}: </span>
                            {reviewText(theirs)}
                            {guessText(guesses.filter((g) => g.match_id === match.id && g.guesser_id === other))}
                            <span className="text-midnight/60"> · tocou: {theirTaps.map((c) => CHANNEL[c] ?? c).join(', ') || 'não'}</span>
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
