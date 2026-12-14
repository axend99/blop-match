import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { campaign, funnelSnapshot, invite, resendReviews, resolveFlag, v2Invite, waitlistPreview } from '@/app/admin/actions';
import { CAMPAIGNS, campaignCounts } from '@/lib/campaigns';
import { v2InviteAudience } from '@/lib/v2InviteService';
import AdminNav from '@/components/admin/AdminNav';
import DoseChart from '@/components/admin/DoseChart';
import FunnelChart from '@/components/admin/FunnelChart';
import { isAdmin, isAdminEmail } from '@/lib/admin';
import BanForm from '@/components/admin/BanForm';
import { FLAG_CATEGORY, flagField } from '@/lib/adminLabels';
import { loadAdminData } from '@/lib/adminData';
import { interestLabel } from '@/lib/i18n';
import pt from '@/lib/i18n/pt';
import { GMAIL_DAILY_LIMIT, WARN_AT, emailsLast24h } from '@/lib/emailVolume';
import { invitedCount } from '@/lib/inviteService';
import { latestSnapshot, loadVisitFunnel } from '@/lib/visitService';
import { loadReviewTracking } from '@/lib/reviewProgressService';
import { countOldLinkRequests, emailBacklog } from '@/lib/reviewService';
import { FUNNEL_ORDER, VISITS_SINCE, splitAtSnapshot, stepRates } from '@/lib/visits';
import { REVIEW_GRACE_MS } from '@/lib/review';
import { AGE_CLOSE_YEARS, candidateFrom, rulerCheck } from '@/lib/matching';
import { isE2eEmail } from '@/lib/e2eUsers';
import { matchingConfig, reviewDelayDays, reviewDueAt, V1_ENDS_AT } from '@/lib/site';
import { leaderboard, nicknameLabel, PRIZE_PLACES, scores as gameScores } from '@/lib/game';
import { CATEGORIES } from '@/lib/interests';
import {
  contactDetail,
  type ContactDetailRow,
  personalityShares,
  reviewProgress,
  partyInterest,
  MIN_N,
  SEGMENTS,
  WHY_NOT,
  byCategory,
  contactClicks,
  dataMode,
  type DataMode,
  byGroup,
  doseResponse,
  funnel,
  gameStats,
  hypotheses,
  igFollow,
  conceptOpinion,
  otherAnswers,
  overview,
  scores,
  sample,
  segment,
  topItems,
  whyNot,
  type Group,
  type Hypothesis,
  type Stat,
} from '@/lib/stats';

// Admin panel (SPEC §8), in Portuguese. Data is read with the service role on the server.
export const dynamic = 'force-dynamic';
export const maxDuration = 60; // the e-mail preview button sends e-mails
export const metadata: Metadata = { title: 'BLOP Match · Admin', robots: { index: false, follow: false } };

const nf = (digits: number) => new Intl.NumberFormat('pt-PT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (v: number | null) => (v === null ? '—' : `${nf(1).format(v * 100)}%`);
const num = (v: number | null, digits = 2) => (v === null ? '—' : nf(digits).format(v));
const signed = (v: number | null, digits: number, unit = '') =>
  v === null ? '—' : `${v > 0 ? '+' : ''}${nf(digits).format(v)}${unit}`;

const CATEGORY_LABEL: Record<string, string> = pt.join.categories;
const SEGMENT_VALUE: Record<string, Record<string, string>> = {
  age_range: pt.join.ageOptions,
  time_in_city: pt.join.timeInCityOptions,
  origin: pt.join.originOptions,
  lang: { en: 'Inglês', pt: 'Português' },
  gender: { ...pt.join.genderOptions, not_given: 'Não indicado / não perguntado' },
  gender_estimate: { woman: 'Mulher', man: 'Homem', unclear: 'Não dá para saber', not_estimated: 'Sem estimativa' },
};
const WHY_NOT_LABEL: Record<string, string> = pt.review.whyNotOptions;
const IG_FOLLOW_LABEL: Record<string, string> = pt.review.igFollowOptions;
const BEST_FOR_LABEL: Record<string, string> = pt.review.bestForOptions;
const PERSONALITY_LABEL: Record<string, string> = pt.review.personalityOptions;
const STATUS: Record<Hypothesis['status'], { label: string; className: string }> = {
  above: { label: 'Acima da meta', className: 'bg-lime text-midnight' },
  below: { label: 'Abaixo da meta', className: 'bg-pink/60 text-midnight' },
  indicative: { label: 'Indicativo (amostra pequena)', className: 'bg-violet/15 text-midnight' },
  insufficient: { label: 'Sem dados', className: 'bg-midnight/10 text-midnight/70' },
};
// What each hypothesis asks and how its number is computed, in plain words.
const TARGETS: Record<Hypothesis['id'], { title: string; target: string; question: string; how: string }> = {
  H0: {
    title: 'Taxa de contacto',
    target: '≥ 40%',
    question: 'As pessoas chegam a falar com o match?',
    how: '% de todas as reviews (dos dois grupos) em que houve contacto.',
  },
  H1: {
    title: 'Compatível conversa mais e fica mais satisfeito',
    target: '≥ +15 p.p. e ≥ +1,0 ponto',
    question: 'Os matches compatíveis funcionam melhor do que os de controlo?',
    how: 'Diferença compatível − controlo em duas coisas: a % que teve uma conversa (sobre todas as reviews do grupo; sem resposta conta como não) e a satisfação média de 1 a 7 (só de quem conversou).',
  },
  H2: {
    title: 'Mais score, mais satisfação',
    target: 'ρ ≥ 0,3',
    question: 'Quanto maior o score de match, maior a satisfação?',
    how: 'Correlação de Spearman entre o score de match atual (interesses em comum com peso por categoria, bónus de raridade e +6 pelo tema de conversa) e a satisfação, em todas as reviews com satisfação (só quem conversou).',
  },
  H3: {
    title: 'Categoria com mais efeito',
    target: '≥ +0,75 ponto',
    question: 'Que tipo de interesse em comum pesa mais?',
    how: 'Por categoria: satisfação de quem partilha pelo menos um item dessa categoria − de quem não partilha (só quem conversou). Mostra a maior diferença entre as categorias com n ≥ 15 dos dois lados (pode ser negativa); se nenhuma chegar a 15, a maior entre as que têm pelo menos 3 de cada lado, como indicativo.',
  },
  H4: {
    title: 'Sensação de coisas em comum',
    target: '≥ +1,0 ponto',
    question: 'Quem tem um match compatível sente que tem mais em comum?',
    how: 'Diferença compatível − controlo na nota "temos coisas em comum" (1 a 7, só de quem conversou).',
  },
};

function compositionLabel(key: string, value: string) {
  if (value === '__other') return 'Outras';
  if (key === 'city') return value.charAt(0).toUpperCase() + value.slice(1);
  return SEGMENT_VALUE[key]?.[value] ?? value;
}

// 95% interval in the same unit as the value.
function hCI(v: Hypothesis['values'][number]) {
  if (!v.ci) return null;
  const f = (x: number) => (v.kind === 'pct' ? pct(x) : v.kind === 'pp' ? signed(x * 100, 1, ' p.p.') : v.kind === 'rho' ? num(x) : signed(x, 2));
  return `IC 95%: ${f(v.ci[0])} a ${f(v.ci[1])}`;
}

function hValue(v: Hypothesis['values'][number]) {
  if (v.kind === 'pct') return pct(v.value);
  if (v.kind === 'pp') return signed(v.value === null ? null : v.value * 100, 1, ' p.p.');
  if (v.kind === 'rho') return num(v.value);
  return signed(v.value, 2);
}

function N({ n }: { n: number }) {
  return <span className="text-xs text-midnight/50"> n = {n}</span>;
}

function PctCell({ s }: { s: Stat }) {
  return (
    <td className="px-2 py-1.5 text-right tabular-nums">
      {pct(s.value)}
      <N n={s.n} />
    </td>
  );
}

function MeanCell({ s }: { s: Stat }) {
  return (
    <td className="px-2 py-1.5 text-right tabular-nums">
      {num(s.value)}
      <N n={s.n} />
    </td>
  );
}

function Section({
  n,
  title,
  description,
  children,
}: {
  n: number | string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-3xl bg-white p-4 sm:p-6">
      <div>
        <h2 className="text-lg font-semibold">
          <span className="mr-2 text-midnight/40">{n}.</span>
          {title}
        </h2>
        {description && <p className="text-sm text-midnight/60">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-max text-sm">
        <thead>
          <tr className="border-b border-midnight/10 text-left text-xs uppercase tracking-wide text-midnight/60">
            {head.map((h, i) => (
              <th key={h} className={`px-2 py-1.5 font-semibold ${i > 0 ? 'text-right' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-midnight/5">{children}</tbody>
      </table>
    </div>
  );
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ grupo?: string; dados?: string }> }) {
  if (!(await isAdmin())) notFound();
  const { grupo, dados } = await searchParams;
  const mode = dataMode(dados);
  const notice = (await cookies()).get('admin_notice')?.value;
  const segmentGroup: Group | 'all' = grupo === 'compativel' ? 'compatible' : grupo === 'controlo' ? 'control' : 'all';

  const { version, shares, participants, matches, reviews, flags, clicks, guesses, experiences, rows, personById, seedCount, e2eCount, pendingCount, openReports, waitlist, tapped } = await loadAdminData(mode);
  const seedShown = participants.filter((p) => p.is_seed).length;
  // Keeps both filters in links.
  const link = (params: { grupo?: string; dados?: DataMode }, hash = '') =>
    `/admin?${new URLSearchParams({ dados: params.dados ?? mode, ...(params.grupo ?? grupo ? { grupo: params.grupo ?? grupo! } : {}) })}${hash}`;
  const live = participants.filter((p) => !p.deleted_at);
  const o = overview({
    participants: participants.map((p) => ({ active: p.active, deleted: Boolean(p.deleted_at) })),
    matches,
    reviews,
    now: new Date(),
    delayDays: reviewDelayDays(),
    graceMs: REVIEW_GRACE_MS,
  });
  // Pending people (being verified or reported) do not count as active.
  const smp = sample({ participants: participants.map((p) => ({ ...p, active: p.active && !p.pending_review })), matches, categories: CATEGORIES });
  const { minSharedCompatible: minShared, minScoreCompatible: minScore, maxAgeGap, maxCompatible, maxControl } = matchingConfig();
  // Match score in practice: mean per group, and how each threshold would work on today's pool.
  const scoreMean = (t: 'compatible' | 'control') => {
    const v = matches.filter((m) => m.type === t).map((m) => m.match_score);
    return { value: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null, n: v.length };
  };
  const ruler = rulerCheck(
    participants.map((p) => candidateFrom(p, isE2eEmail(p.email) ? 'test' : 'real')),
    shares,
    maxAgeGap,
    [10, 12, 14, 16, 18, 20],
  );
  const byNewest = (a?: string | null, b?: string | null) => (b ?? '').localeCompare(a ?? '');
  const openFlags = flags.filter((f) => !f.resolved_at).sort((a, b) => byNewest(a.created_at, b.created_at));
  const doneFlags = flags
    .filter((f) => f.resolved_at)
    .sort((a, b) => byNewest(a.resolved_at, b.resolved_at))
    .slice(0, 20);

  return (
    // Wider than the participant layout on desktop.
    <div className="relative left-1/2 w-[calc(100vw-2rem)] max-w-6xl -translate-x-1/2 space-y-6 text-midnight">
      <AdminNav version={version} tab="painel" mode={mode} href={(dados) => link({ dados })} seedCount={seedCount} e2eCount={e2eCount} toReview={pendingCount + openReports} />
      {notice && <p className="rounded-2xl bg-lime/60 p-3 text-sm font-medium">{notice}</p>}
      {await (async () => {
        const e = await emailsLast24h();
        const warn = e.total >= WARN_AT;
        return (
          <p className={`rounded-2xl p-3 text-sm ${warn ? 'bg-pink/50 font-semibold' : 'bg-white'}`}>
            {warn ? '⚠️ ' : ''}E-mails enviados nas últimas 24 h: <b className="tabular-nums">{e.total}</b> de ~{GMAIL_DAILY_LIMIT} (limite do
            Gmail) · estudo {e.study} · convites {e.invites} · links de login pelo menos {e.logins}.
            {warn &&
              ' Perto do limite: se for ultrapassado, os e-mails do estudo voltam a ser tentados de hora a hora, mas os links de login falham e ninguém consegue entrar até baixar.'}
          </p>
        );
      })()}
      {openFlags.length > 0 && (
        <a href="#alertas" className="block rounded-2xl bg-pink/50 p-4 font-medium">
          ⚠️ {openFlags.length} {openFlags.length === 1 ? 'alerta de conteúdo por ver' : 'alertas de conteúdo por ver'}
        </a>
      )}

      <details className="rounded-3xl bg-white p-4 text-sm sm:px-6">
        <summary className="cursor-pointer font-semibold">Como ler este painel</summary>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-midnight/80">
          <li>
            <b>Match compatível</b>: <b>v2</b> (matches desde 3/11/2026): score do match de pelo menos {minScore}. Cada interesse em
            comum vale o peso da categoria (música e animais 1,5; fitness 1,25; atividades 0,5; o resto 1) × (1 + bónus de raridade:
            +2 se menos de 15% das pessoas o têm, +1 se menos de 30%), e +6 quando o tema de conversa de uma pessoa é um dos interesses
            da outra (em cada sentido). Na v2 só há matches com a mesma língua e até {maxAgeGap} anos de diferença, nos dois grupos.{' '}
            <b>v1</b>: pelo menos {minShared} pontos de compatibilidade (1 por interesse em comum, mais 1 se a diferença de idade for de
            até {AGE_CLOSE_YEARS} anos). <b>Match de controlo</b>: abaixo da régua da sua versão. O grupo é sempre calculado com a
            régua atual (o tipo original fica no CSV, coluna assigned_type; os pontos na coluna points e o score na coluna score). O
            matching cria um compatível com o maior score entre quem passa a régua, e um controlo sorteado entre quem não tem nada em
            comum (senão, o de menor score abaixo da régua); se não houver ninguém adequado, a vaga fica aberta para os dias seguintes. O controlo serve de comparação: mostra o que acontece sem compatibilidade.
          </li>
          <li>
            <b>Review</b>: uma pessoa a avaliar um match, {reviewDelayDays()} {reviewDelayDays() === 1 ? 'dia' : 'dias'} depois. Cada match dá até 2 reviews (uma de cada
            lado).
          </li>
          <li>
            As perguntas de satisfação, fluidez, &quot;coisas em comum&quot; e &quot;voltar a encontrar&quot; (notas de 1 a 7) só
            são feitas a quem <b>conversou</b>; as médias são só dessas pessoas.
          </li>
          <li>
            <b>n</b>: quantas respostas entram no número. <b>p.p.</b> (pontos percentuais): diferença entre duas percentagens
            (ex.: 60% − 45% = +15 p.p.).
          </li>
          <li>
            <b>ρ de Spearman</b>: de −1 a 1. Positivo = mais score de match anda junto com mais satisfação; 0 = sem relação. A meta é
            ≥ 0,3.
          </li>
          <li>
            <b>Indicativo</b>: menos de {MIN_N} respostas em alguma das contagens usadas (ver o n de cada cartão); o valor aparece na mesma, com o intervalo de confiança de 95% (IC 95%), que mostra quanto pode variar só por acaso. <b>Sem dados</b>: ainda não há respostas para calcular.
          </li>
        </ul>
      </details>

      <Section
        n={1}
        title="Amostra"
        description="Quem participa, quantos matches foram criados e o que os pares têm em comum."
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Participantes', `${smp.people}`, `${smp.active} ativos${mode === 'tudo' && seedShown ? ` · ${seedShown} de seed` : ''}`],
            ['Matches', `${smp.matches}`, `${smp.compatible} compatíveis · ${smp.control} controlo`],
            [
              'Matches por pessoa',
              num(smp.perPersonMean, 1),
              `cada match conta para as duas pessoas (máx. ${maxCompatible + maxControl}: ${maxCompatible} compatíveis + ${maxControl} de controlo; até 14/12 eram 3 + 1)`,
            ],
            ['Reviews', `${o.reviews}`, `taxa de resposta ${pct(o.responseRate.value)} (n = ${o.responseRate.n}: matches já abertos × 2)`],
          ].map(([label, value, sub]) => (
            <div key={label} className="rounded-2xl bg-paper p-3">
              <p className="text-xs uppercase tracking-wide text-midnight/60">{label}</p>
              <p className="text-2xl font-bold tabular-nums">{value}</p>
              <p className="text-xs text-midnight/50">{sub}</p>
            </div>
          ))}
        </div>
        {smp.people > 0 && (
          <p className="text-sm">
            <span className="text-midnight/60">Nº de matches por pessoa: </span>
            {smp.perPerson.map((b) => `${b.bucket}: ${pct(b.share.value)}`).join(' · ')}
            <span className="text-midnight/60"> · média de {num(smp.interestsMean, 1)} interesses escolhidos por pessoa</span>
          </p>
        )}

        <h3 className="pt-2 text-sm font-semibold">Quem são (% dos participantes)</h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 [&>*]:min-w-0">
          {smp.composition.map((c) => (
            <div key={c.key}>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-midnight/60">{c.label}</h4>
              <Table head={['', '%']}>
                {c.values.map((v) => (
                  <tr key={v.value}>
                    <td className="px-2 py-1">{compositionLabel(c.key, v.value)}</td>
                    <PctCell s={v.share} />
                  </tr>
                ))}
              </Table>
            </div>
          ))}
        </div>

        <h3 className="pt-2 text-sm font-semibold">O que os pares têm em comum (% dos matches de cada grupo)</h3>
        <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
          <Table head={['Interesses', 'Compatível', 'Controlo']}>
            <tr>
              <td className="px-2 py-1.5">Média de itens em comum</td>
              <MeanCell s={smp.sharedMean.compatible} />
              <MeanCell s={smp.sharedMean.control} />
            </tr>
            <tr>
              <td className="px-2 py-1.5">Score de match médio (atual)</td>
              <MeanCell s={scoreMean('compatible')} />
              <MeanCell s={scoreMean('control')} />
            </tr>
            {smp.sharedByCategory.map((c) => (
              <tr key={c.category}>
                <td className="px-2 py-1.5">Pelo menos 1 em {CATEGORY_LABEL[c.category]}</td>
                <PctCell s={c.compatible} />
                <PctCell s={c.control} />
              </tr>
            ))}
          </Table>
          <Table head={['Mesmo perfil', 'Compatível', 'Controlo']}>
            {smp.sameProfile.map((f) => (
              <tr key={f.key}>
                <td className="px-2 py-1.5">{f.label}</td>
                <PctCell s={f.compatible} />
                <PctCell s={f.control} />
              </tr>
            ))}
          </Table>
        </div>
        <p className="text-xs text-midnight/60">
          Base: participantes não anonimizados e os matches entre eles (matches com pessoas que pediram para apagar os dados não
          contam aqui). O controlo partilha poucos interesses por desenho; o perfil (idade, cidade…) não entra no matching.
        </p>

        <h3 className="pt-2 text-sm font-semibold">Régua do score na prática (compatível a partir de {minScore})</h3>
        <p className="text-sm text-midnight/60">
          Com os {ruler.people} participantes que podem receber matches hoje (v2, com password, ativos) e os {ruler.pairs} pares que o matching
          aceita (mesma língua, até {maxAgeGap} anos de diferença, sem convites entre si): que parte dos pares passaria cada régua e quantas
          pessoas ficariam sem nenhum candidato compatível (ignorando quem já tiveram como match).
        </p>
        <div className="max-w-md">
          <Table head={['Régua', 'Pares compatíveis', 'Pessoas sem candidato']}>
            {ruler.rows.map((r) => (
              <tr key={r.threshold} className={r.threshold === minScore ? 'font-semibold' : ''}>
                <td className="px-2 py-1.5">
                  {r.threshold}
                  {r.threshold === minScore ? ' (atual)' : ''}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">{r.pairShare === null ? '—' : `${Math.round(r.pairShare * 100)}%`}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{r.withoutCandidate}</td>
              </tr>
            ))}
          </Table>
        </div>
      </Section>

      <Section
        n="1b"
        title="Funil de visitas (site)"
        description="Quantas visitas chegaram a cada passo do cadastro. Uma visita é um separador do browser: conta uma vez por passo, mesmo que a pessoa recarregue a página."
      >
        {await (async () => {
          const [v, snap] = await Promise.all([loadVisitFunnel(), latestSnapshot()]);
          if (!v.since) return <p className="text-sm text-midnight/60">Ainda sem visitas contadas.</p>;
          const STEP_LABEL = { home: 'Página inicial', login: 'Página de login', accounts: 'Contas criadas', profiles: 'Perfis completos' };
          const split = snap ? splitAtSnapshot(v.total, snap) : null;
          const rates = split && { before: stepRates(split.before), after: stepRates(split.after) };
          const cell = (n: number, r: number | null) => (
            <>
              <b>{n}</b>
              {r !== null && <span className="text-midnight/60"> · {Math.round(r * 100)}%</span>}
            </>
          );
          const when = (iso: string) =>
            new Date(iso).toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
          const steps = [
            ['Página inicial', v.total.home],
            ['Página de login', v.total.login],
            ['Contas criadas', v.total.accounts],
            ['Perfis completos', v.total.profiles],
          ] as const;
          const top = Math.max(1, ...steps.map(([, n]) => n));
          return (
            <>
              <ul className="space-y-2">
                {steps.map(([label, n], i) => (
                  <li key={label} className="text-sm">
                    <div className="flex justify-between">
                      <span>{label}</span>
                      <span className="tabular-nums">
                        <b>{n}</b>
                        {i > 0 && steps[i - 1][1] > 0 && <span className="text-midnight/60"> · {Math.round((n / steps[i - 1][1]) * 100)}% do passo anterior</span>}
                      </span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-paper">
                      <div className="h-2 rounded-full bg-violet" style={{ width: `${(n / top) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
              {split && rates && snap && (
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">Antes × depois de “{snap.label}” ({when(snap.taken_at)})</h3>
                  <Table head={['Passo', 'Antes', 'Depois']}>
                    {FUNNEL_ORDER.map((k, i) => (
                      <tr key={k} className="tabular-nums">
                        <td className="px-2 py-1.5">{STEP_LABEL[k]}</td>
                        <td className="px-2 py-1.5 text-right">{cell(split.before[k], rates.before[i])}</td>
                        <td className="px-2 py-1.5 text-right">{cell(split.after[k], rates.after[i])}</td>
                      </tr>
                    ))}
                  </Table>
                  <p className="text-xs text-midnight/60">
                    % = do passo anterior. Compara as percentagens, não os números: o “depois” ainda está a crescer.
                  </p>
                </div>
              )}
              <form action={funnelSnapshot} className="flex flex-wrap items-center gap-2">
                <input
                  name="label"
                  required
                  maxLength={120}
                  placeholder="Nome da mudança, p. ex. página inicial nova"
                  aria-label="Nome da fotografia"
                  className="min-w-0 flex-1 rounded-full border border-midnight/20 bg-white px-3 py-1.5 text-sm"
                />
                <button className="rounded-full border border-midnight/20 bg-white px-3 py-1.5 text-sm font-medium">
                  Guardar fotografia do funil
                </button>
              </form>
              <Table head={['Dia', 'Inicial', 'Login', 'Contas', 'Formulário', 'Perfis']}>
                {v.days.slice(0, 14).map((d) => (
                  <tr key={d.day} className="tabular-nums">
                    <td className="px-2 py-1.5">{d.day.split('-').reverse().slice(0, 2).join('/')}</td>
                    {[d.home, d.login, d.accounts, d.join, d.profiles].map((n, i) => (
                      <td key={i} className="px-2 py-1.5 text-right">
                        {n}
                      </td>
                    ))}
                  </tr>
                ))}
              </Table>
              <p className="text-xs text-midnight/60">
                Desde {v.since.split('-').reverse().join('/')} (às {new Date(VISITS_SINCE).toLocaleTimeString('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' })}). Robôs, a equipa (admins) e as contas de teste não contam nas contas e
                perfis; as visitas são anónimas, por isso as da equipa contam. Quem entra pelo Google ou por um link já com sessão pode
                saltar a página de login, e quem já tem conta pode passar pelo login sem criar conta nova. A coluna Formulário (na tabela
                por dia) não entra no funil: o link de acesso abre um separador novo e quem volta sem perfil abre-o outra vez, por isso
                conta mais do que as contas criadas. Compara os passos como
                tendência, não como percentagens exatas. Mais detalhe (origem das visitas, país) na aba Analytics da Vercel.
              </p>
            </>
          );
        })()}
      </Section>

      <Section
        n="1c"
        title="Andamento das reviews"
        description="Quantas reviews esperávamos até agora, quantas chegaram e onde as pessoas param pelo caminho: pedido por e-mail, toque no botão, formulário aberto, review enviada."
      >
        {await (async () => {
          const [t, oldLink, backlog] = await Promise.all([loadReviewTracking(), countOldLinkRequests(), emailBacklog()]);
          const pendingEmails = backlog.nudges + backlog.requests + backlog.reminders;
          const pr = reviewProgress({
            matches,
            people: new Set(participants.filter((p) => !p.deleted_at).map((p) => p.id)),
            requests: t.requests,
            reviews,
            clicks: t.clicks,
            views: t.views,
            now: new Date(),
            delayDays: reviewDelayDays(),
            graceMs: REVIEW_GRACE_MS,
          });
          const pct = (n: number, of: number) => (of > 0 ? ` · ${Math.round((n / of) * 100)}%` : '');
          const share = (n: number, of: number, what: string) => (of > 0 ? `${Math.round((n / of) * 100)}% ${what}` : '');
          const steps: [string, number, string][] = [
            ['Reviews esperadas até agora', pr.due, `matches com ${reviewDelayDays()} ${reviewDelayDays() === 1 ? 'dia' : 'dias'} ou mais, uma por pessoa`],
            ['Pedidos enviados por e-mail', pr.requested, share(pr.requested, pr.due, 'das esperadas')],
            ['Tocaram no botão do pedido', pr.clickedOpen, share(pr.clickedOpen, pr.requested, 'dos pedidos')],
            ['Lembretes enviados', pr.reminded, share(pr.reminded, pr.requested, 'dos pedidos')],
            ['Tocaram no botão do lembrete', pr.clickedReminder, share(pr.clickedReminder, pr.reminded, 'dos lembretes')],
            ['Abriram o formulário (por qualquer caminho)', pr.viewed, share(pr.viewed, pr.due, 'das esperadas')],
            ['Reviews recebidas', pr.reviewed, share(pr.reviewed, pr.due, 'das esperadas')],
          ];
          return (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Taxa de resposta', pr.due ? `${Math.round((pr.reviewed / pr.due) * 100)}%` : '—'],
                  ['Recebidas / esperadas', `${pr.reviewed} / ${pr.due}`],
                  ['À espera (sem lembrete ainda)', `${pr.waitingAfterRequest}`],
                  ['Ainda não chegou a altura', `${pr.notDue}`],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-2xl bg-paper p-3">
                    <p className="text-xs uppercase tracking-wide text-midnight/60">{label}</p>
                    <p className="text-2xl font-bold tabular-nums">{value}</p>
                  </div>
                ))}
              </div>
              <Table head={['Passo', 'Nº']}>
                {steps.map(([label, n, note]) => (
                  <tr key={label} className="tabular-nums">
                    <td className="px-2 py-1.5">
                      {label}
                      {note && <span className="block text-xs text-midnight/50">{note}</span>}
                    </td>
                    <td className="px-2 py-1.5 text-right font-semibold">{n}</td>
                  </tr>
                ))}
              </Table>
              <Table head={['', 'Compatível', 'Controlo']}>
                <tr className="tabular-nums">
                  <td className="px-2 py-1.5">Recebidas / esperadas</td>
                  <td className="px-2 py-1.5 text-right">{pr.compatible.reviewed} / {pr.compatible.due}{pct(pr.compatible.reviewed, pr.compatible.due)}</td>
                  <td className="px-2 py-1.5 text-right">{pr.control.reviewed} / {pr.control.due}{pct(pr.control.reviewed, pr.control.due)}</td>
                </tr>
              </Table>
              <p className={`rounded-2xl p-3 text-sm ${pendingEmails > 0 ? 'bg-pink/30' : 'bg-lime/30'}`}>
                {pendingEmails === 0
                  ? 'Sem e-mails em atraso: tudo o que já devia ter saído saiu.'
                  : `E-mails por enviar neste momento: ${backlog.nudges} “Já falaste?”, ${backlog.requests} pedidos de review, ${backlog.reminders} lembretes. Saem no próximo envio (de hora a hora, das 8h às 21h UTC); se este número não descer de uma hora para a outra, há um problema.`}
              </p>
              {oldLink > 0 && (
                <form action={resendReviews} className="space-y-1 rounded-2xl bg-pink/30 p-3 text-sm">
                  <p>
                    <b>{oldLink}</b> {oldLink === 1 ? 'pessoa recebeu' : 'pessoas receberam'} o pedido de review com o link antigo (antes de
                    26/10), que depois de entrar não levava ao formulário, e ainda não {oldLink === 1 ? 'respondeu' : 'responderam'}.
                  </p>
                  <button className="rounded-full bg-violet px-4 py-1.5 font-semibold text-white">Reenviar com o link novo</button>
                </form>
              )}
              <ul className="space-y-0.5 text-sm">
                <li>Reviews que chegaram depois do lembrete: <b>{pr.reviewedAfterReminder}</b></li>
                <li>Ainda sem review depois do lembrete: <b>{pr.waitingAfterReminder}</b></li>
                <li>
                  Tempo mediano do pedido à review:{' '}
                  <b>{pr.medianHours === null ? '—' : pr.medianHours < 24 ? `${Math.round(pr.medianHours)} h` : `${(pr.medianHours / 24).toFixed(1)} dias`}</b>
                </li>
              </ul>
              <p className="text-xs text-midnight/60">
                Uma review por pessoa e por match (cada match espera até 2). Os toques nos botões dos e-mails e a abertura do formulário
                só são contados desde 26/10; os e-mails enviados antes disso não têm contagem de toques. Não contamos aberturas de
                e-mail: hoje a maior parte das apps de e-mail abre ou bloqueia as imagens sozinhas, por isso esse número não seria
                fiável. Alguns filtros de e-mail empresariais abrem os links sozinhos, o que pode aumentar um pouco os toques. Quem saiu do estudo continua a contar (pode avaliar); quem pediu para apagar os dados não.
              </p>
            </>
          );
        })()}
      </Section>

      <Section
        n={2}
        title="Placar das hipóteses"
        description="As perguntas do estudo. Cada cartão diz o que testa, como se calcula e se já passou a meta."
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {hypotheses(rows).map((h) => (
            <div key={h.id} className="space-y-2 rounded-2xl border border-midnight/10 p-4">
              <div className="flex items-start justify-between gap-2">
                <p className="font-semibold">
                  {h.id} · {TARGETS[h.id].title}
                </p>
                <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS[h.status].className}`}>
                  {STATUS[h.status].label}
                </span>
              </div>
              <p className="text-sm">{TARGETS[h.id].question}</p>
              {h.category && <p className="text-sm font-medium">{CATEGORY_LABEL[h.category]}</p>}
              {h.values.map((v) => (
                <div key={v.label}>
                  <p>
                    <span className="text-2xl font-bold tabular-nums">{hValue(v)}</span>{' '}
                    <span className="text-sm text-midnight/60">{v.label}</span>
                  </p>
                  {hCI(v) && <p className="text-xs tabular-nums text-midnight/60">{hCI(v)}</p>}
                </div>
              ))}
              {h.status === 'indicative' && h.meetsTarget !== null && (
                <p className="text-sm font-medium">{h.meetsTarget ? 'Por agora, acima da meta' : 'Por agora, abaixo da meta'}</p>
              )}
              <p className="text-sm text-midnight/60">Meta: {TARGETS[h.id].target}</p>
              <p className="text-xs text-midnight/60">{TARGETS[h.id].how}</p>
              <p className="text-xs text-midnight/50">{h.ns.map((x) => `${x.label}: n = ${x.n}`).join(' · ') || 'n = 0'}</p>
            </div>
          ))}
        </div>
        <p className="text-xs text-midnight/60">
          Unidade: a review (uma pessoa a avaliar um match; cada match dá até 2 reviews, não independentes). &quot;Indicativo&quot;
          quando algum grupo usado tem n &lt; {MIN_N}: o valor é calculado na mesma, mas com poucos dados pode ser acaso. O IC 95%
          (intervalo de confiança) mostra essa incerteza: se o intervalo de uma diferença inclui 0 (ou o de ρ inclui 0), ainda
          não dá para dizer que há efeito. Os IC são aproximados: tratam cada review como independente, mas cada match dá até 2,
          por isso são mais estreitos do que deviam; um intervalo que exclui 0 não chega, sozinho, para concluir que há efeito.
          H3: categorias com n ≥ {MIN_N} com e sem item partilhado (ou ≥ 3, como indicativo); o IC de H3 é otimista, porque é a
          melhor de várias categorias.
        </p>
      </Section>

      <Section
        n="2b"
        title="H0 em detalhe: do match à conversa"
        description="Onde as pessoas param entre receber um match e ter uma conversa, quem toma a iniciativa, e o que distingue quem contacta de quem não contacta."
      >
        {(() => {
          const d = contactDetail(rows as unknown as ContactDetailRow[], tapped);
          const line = (label: string, s: Stat, note?: string) => (
            <tr key={label}>
              <td className="px-2 py-1.5">
                {label}
                {note && <span className="block text-xs text-midnight/50">{note}</span>}
              </td>
              <PctCell s={s} />
            </tr>
          );
          const PERSONALITY: Record<string, string> = pt.review.personalityOptions;
          return (
            <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Funil (todas as reviews)</h3>
                <Table head={['Etapa', '% das reviews']}>
                  {line('Contactou o match', d.funnel.contacted)}
                  {line('Teve uma conversa a sério', d.funnel.talked, `${pct(d.talkedOfContacted.value)} de quem contactou`)}
                  {line('Próximo passo (quer voltar a ver ou já combinou)', d.funnel.nextStep)}
                  {line('Encontrou-se ou tem encontro combinado', d.funnel.metOrPlanned)}
                </Table>
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Quem contacta e quem não</h3>
                <Table head={['', 'Valor']}>
                  {line('Fui eu a tomar a iniciativa', d.whoFirst[0], 'entre quem contactou')}
                  <tr>
                    <td className="px-2 py-1.5">À vontade ao contactar (1–7)</td>
                    <MeanCell s={d.comfort} />
                  </tr>
                  <tr>
                    <td className="px-2 py-1.5">Interesse no match (1–7): quem contactou</td>
                    <MeanCell s={d.interestContacted} />
                  </tr>
                  <tr>
                    <td className="px-2 py-1.5">Interesse no match (1–7): quem não contactou</td>
                    <MeanCell s={d.interestNotContacted} />
                  </tr>
                  {d.whyNot
                    .filter((w) => w.value)
                    .map((w) => line(`Não contactou: ${WHY_NOT_LABEL[w.key] ?? w.key}`, w, 'entre quem não contactou'))}
                </Table>
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Compatível × controlo (% das reviews de cada grupo)</h3>
                <Table head={['Etapa', 'Compatível', 'Controlo', 'Diferença']}>
                  {(
                    [
                      ['Contactou o match', 'contacted'],
                      ['Teve uma conversa a sério', 'talked'],
                      ['Próximo passo', 'nextStep'],
                      ['Encontrou-se ou tem encontro combinado', 'metOrPlanned'],
                    ] as const
                  ).map(([label, k]) => {
                    const [c, k2] = [d.byGroup[0][k], d.byGroup[1][k]];
                    const diff = c.value === null || k2.value === null ? null : (c.value - k2.value) * 100;
                    return (
                      <tr key={k}>
                        <td className="px-2 py-1.5">{label}</td>
                        <PctCell s={c} />
                        <PctCell s={k2} />
                        <td className="px-2 py-1.5 text-right tabular-nums">{signed(diff, 1, ' p.p.')}</td>
                      </tr>
                    );
                  })}
                </Table>
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Toques nos botões × o que disseram</h3>
                <Table head={['', '%']}>
                  {line('Tocou no botão de WhatsApp ou Instagram', d.taps.tapped)}
                  {line('Tocou e diz que contactou', d.taps.tappersContacted, 'tocar não é o mesmo que mandar mensagem')}
                  {line('Diz que contactou e tinha tocado', d.taps.contactedTapped)}
                </Table>
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Por match e por perfil (% que contactou)</h3>
                <Table head={['', '% contactou']}>
                  {line('Match em que pelo menos um dos dois contactou', d.matches.anySideContacted, `${d.matches.withReview} matches com review`)}
                  {line('As duas reviews concordam se houve contacto', d.matches.agreeOnContact, `${d.matches.bothReviewed} matches avaliados pelos dois`)}
                  {d.byPersonality.map((p) => line(`Personalidade: ${PERSONALITY[p.key] ?? p.key}`, p))}
                  {d.byTimeInCity.map((t) => line(`Tempo na cidade: ${SEGMENT_VALUE.time_in_city?.[t.key] ?? t.key}`, t))}
                </Table>
              </div>
            </div>
          );
        })()}
        <p className="text-xs text-midnight/60">
          Base: reviews (uma pessoa a avaliar um match). Com poucos dados, compara sobretudo as tendências, não as décimas. Quem
          responde à review tende a ser quem se envolveu mais, por isso &quot;fui eu a tomar a iniciativa&quot; costuma sair alto.
        </p>
      </Section>

      {version !== 'v1' &&
        (() => {
          // The game is v2 only: matches from before v2 never count (also between people who joined v2 later).
          const gameMatches = matches
            .filter((m) => m.created_at >= V1_ENDS_AT)
            .map((m) => ({ ...m, reviewOpen: reviewDueAt(m.created_at) <= new Date() }));
          const g = gameStats({ participants, matches: gameMatches, reviews, guesses });
          // Same leaderboard as the participants see, with real names (prize: top 3).
          const v2 = participants.filter((p) => p.cohort === 'v2' && !p.deleted_at);
          const inV2 = new Set(v2.map((p) => p.id));
          const board = leaderboard(
            new Map(
              [
                ...gameScores({
                  invites: v2.reduce(
                    (m, p) => (p.invited_by && p.password ? m.set(p.invited_by, (m.get(p.invited_by) ?? 0) + 1) : m),
                    new Map<string, number>(),
                  ),
                  people: v2.map((p) => ({ id: p.id })),
                  matches: gameMatches.filter((m) => inV2.has(m.a_id) && inV2.has(m.b_id)),
                  reviews,
                  guesses,
                }),
              ].filter(([id]) => personById.get(id)?.active && personById.get(id)?.password && !personById.get(id)?.is_ghost),
            ),
          );
          return (
            <Section
              n="2b"
              title="Jogo da password (v2)"
              description="Cada pessoa da v2 escolhe uma palavra secreta e tenta dizê-la nas conversas o máximo de vezes. Pode adivinhar a do match quando quiser, com 2 pistas (número de letras e tipo de palavra) e 3 tentativas por match, e vê logo se acertou. Conta como certo a mesma palavra noutro idioma (heart = coração) ou noutra forma (plural, género, gralha), verificado pelo Claude. Pontos: +5 / +3 / +1 por password descoberta à 1.ª / 2.ª / 3.ª tentativa, +1 por cada vez que disse a sua (declarado na review, até 3 por match), +1 por mandar a primeira mensagem (declarado), +1 por review, +4 por amigo convidado que entra no jogo (até 5). Quem convidou e quem foi convidado nunca fazem match entre si."
            >
              <Table head={['', '%']}>
                <tr>
                  <td className="px-2 py-1.5">Pessoas da v2 com password escolhida</td>
                  <PctCell s={g.withPassword} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Reviews em que a pessoa disse a password pelo menos uma vez</td>
                  <PctCell s={g.saidAny} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Matches com pelo menos um palpite</td>
                  <PctCell s={g.matchesWithGuess} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Pessoas que tentaram adivinhar (por match)</td>
                  <PctCell s={g.playersGuessed} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">… das quais tentaram antes de fazer a review</td>
                  <PctCell s={g.guessedBeforeReview} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Descobriram a password (de quem tentou)</td>
                  <PctCell s={g.right} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Descobriram: matches compatíveis</td>
                  <PctCell s={g.rightByGroup.compatible} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Descobriram: matches de controlo</td>
                  <PctCell s={g.rightByGroup.control} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Fizeram a review, entre quem tentou adivinhar</td>
                  <PctCell s={g.reviewedIfGuessed} />
                </tr>
                <tr>
                  <td className="px-2 py-1.5">Fizeram a review, entre quem não tentou</td>
                  <PctCell s={g.reviewedIfNot} />
                </tr>
              </Table>
              <p className="text-xs text-midnight/60">
                Por match = cada pessoa em cada match. Média de tentativas de quem tentou:{' '}
                {g.triesMean === null ? '—' : g.triesMean.toFixed(1).replace('.', ',')}. Média de vezes que disse a password (0 a 3+):{' '}
                {g.saidMean === null ? '—' : g.saidMean.toFixed(1).replace('.', ',')}. As reviews só contam matches com a avaliação
                já aberta. As passwords e os palpites de cada pessoa estão na aba Participantes.
              </p>
              <p className="text-xs text-midnight/60">
                Quão divertido foi o jogo (1–7, na avaliação da experiência):{' '}
                {(() => {
                  const fun = experiences.filter((e) => e.game_fun_1_7 != null).map((e) => e.game_fun_1_7!);
                  return fun.length ? `${(fun.reduce((a, b) => a + b, 0) / fun.length).toFixed(1).replace('.', ',')} (n = ${fun.length})` : '— (n = 0)';
                })()}
              </p>
              <h3 className="pt-2 font-semibold">Ranking (prémio: entrada grátis na festa para os {PRIZE_PLACES} primeiros lugares)</h3>
              {board.length === 0 ? (
                <p className="text-sm text-midnight/60">Ainda ninguém tem pontos.</p>
              ) : (
                <Table head={['#', 'Pessoa', 'Aparece como', 'Pontos', 'Descobriu', 'Disse', '1.ª msg', 'Reviews', 'Convites']}>
                  {board.slice(0, 20).map((r) => {
                    const p = personById.get(r.id)!;
                    return (
                      <tr key={r.id} className={r.rank <= PRIZE_PLACES ? 'bg-lime/40' : ''}>
                        <td className="px-2 py-1.5">{r.rank}</td>
                        <td className="px-2 py-1.5">{p.name}</td>
                        <td className="px-2 py-1.5">{p.leaderboard_show_name ? 'nome' : nicknameLabel(p.nickname, pt.game)}</td>
                        <td className="px-2 py-1.5">{r.score.points}</td>
                        <td className="px-2 py-1.5">{r.score.rightGuesses}</td>
                        <td className="px-2 py-1.5">{r.score.said}</td>
                        <td className="px-2 py-1.5">{r.score.firstMessages}</td>
                        <td className="px-2 py-1.5">{r.score.reviews}</td>
                        <td className="px-2 py-1.5">{r.score.invites}</td>
                      </tr>
                    );
                  })}
                </Table>
              )}
            </Section>
          );
        })()}

      {(() => {
        // Perceived compatibility: why matches rated 1–3 for interest seemed less interesting.
        const low = reviews.filter((r) => r.interest_1_7 <= 3);
        const answered = low.filter((r) => r.low_interest_reasons?.length);
        return (
          <Section
            n="2c"
            title="Porque um match pareceu pouco interessante"
            description="Quando alguém dá 1 a 3 ao interesse do match, a review pergunta porquê (opcional, várias respostas). Só existe nas reviews feitas depois de 18/11/2026."
          >
            <p className="text-sm">
              Reviews com interesse 1 a 3: <strong>{low.length}</strong> · responderam ao porquê: <strong>{answered.length}</strong>
            </p>
            {answered.length > 0 && (
              <Table head={['Motivo', 'Reviews', '% de quem respondeu']}>
                {Object.entries(pt.review.lowReasonOptions).map(([key, label]) => {
                  const n = answered.filter((r) => r.low_interest_reasons!.includes(key)).length;
                  return (
                    <tr key={key}>
                      <td className="px-2 py-1.5">{label}</td>
                      <td className="px-2 py-1.5">{n}</td>
                      <td className="px-2 py-1.5">{Math.round((100 * n) / answered.length)}%</td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </Section>
        );
      })()}

      <Section n={3} title="Funil por grupo" description="De todas as reviews de cada grupo, que % chegou a cada etapa: contacto, conversa, próximo passo (quer voltar a ver ou já combinou) e encontro.">
        {(() => {
          const f = funnel(rows);
          return (
            <>
              <FunnelChart
                data={f.map((s) => ({
                  label: s.label,
                  compatible: s.compatible.value === null ? null : s.compatible.value * 100,
                  control: s.control.value === null ? null : s.control.value * 100,
                }))}
              />
              <Table head={['Etapa', 'Compatível', 'Controlo']}>
                {f.map((s) => (
                  <tr key={s.key}>
                    <td className="px-2 py-1.5">{s.label}</td>
                    <PctCell s={s.compatible} />
                    <PctCell s={s.control} />
                  </tr>
                ))}
              </Table>
              <p className="text-xs text-midnight/60">Base: reviews de cada grupo (100%).</p>
            </>
          );
        })()}
      </Section>

      <Section n="3b" title="Cliques nos botões de contacto (tentativas de contacto)" description="Quem tocou no botão de WhatsApp ou Instagram na página do match, e como isso se compara com o que disse na review.">
        {(() => {
          const cc = contactClicks({
            matches,
            deleted: new Set(participants.filter((p) => p.deleted_at).map((p) => p.id)),
            seed: new Set(participants.filter((p) => p.is_seed).map((p) => p.id)),
            instagram: new Set(participants.filter((p) => p.instagram).map((p) => p.id)),
            clicks,
            reviews: rows.map((r) => ({ ...r.review, match_id: r.match_id })),
          });
          const cols = [cc.all, cc.compatible, cc.control];
          const line = (label: string, pick: (x: (typeof cols)[number]) => Stat) => (
            <tr key={label}>
              <td className="px-2 py-1.5">{label}</td>
              {cols.map((c, i) => (
                <PctCell key={i} s={pick(c)} />
              ))}
            </tr>
          );
          return (
            <>
              <h3 className="text-sm font-semibold">Tentativas (todos os lados de matches, com ou sem review)</h3>
              <Table head={['', 'Todos', 'Compatível', 'Controlo']}>
                {line('Tocou em algum botão', (c) => c.clicked)}
                {line('Tocou no WhatsApp', (c) => c.whatsapp)}
                {line('Tocou no Instagram (se a outra pessoa tem)', (c) => c.instagram)}
              </Table>
              <h3 className="pt-2 text-sm font-semibold">Toque × resposta da review (lados com review; toques antes da review)</h3>
              <Table head={['', 'Todos', 'Compatível', 'Controlo']}>
                {line('Tocou e houve contacto', (c) => c.clickedContacted)}
                {line('Tocou mas não houve contacto (barreira)', (c) => c.clickedNotContacted)}
                {line('Não tocou, contactou primeiro', (c) => c.notClickedContactedMe)}
                {line('Não tocou, a outra pessoa contactou', (c) => c.notClickedContactedThem)}
                {line('Nem tocou nem houve contacto', (c) => c.neither)}
                {line('De quem tocou: teve conversa', (c) => c.clickedThenTalked)}
              </Table>
              <h3 className="pt-2 text-sm font-semibold">Já se seguem no Instagram? (reviews em que as duas pessoas têm Instagram)</h3>
              <Table head={['', 'Compatível', 'Controlo']}>
                {igFollow(rows).map((f) => (
                  <tr key={f.option}>
                    <td className="px-2 py-1.5">{IG_FOLLOW_LABEL[f.option]}</td>
                    <PctCell s={f.compatible} />
                    <PctCell s={f.control} />
                  </tr>
                ))}
              </Table>
              <p className="text-sm">
                Motivos na barreira (todos):{' '}
                {cc.all.barrierReasons
                  .filter((b) => b.share.value)
                  .map((b) => `${WHY_NOT_LABEL[b.reason] ?? b.reason} ${pct(b.share.value)}`)
                  .join(' · ') || '—'}{' '}
                <N n={cc.all.barrierReasons[0]?.share.n ?? 0} />
              </p>
              <p className="text-xs text-midnight/60">
                Unidade: lado do match (uma pessoa num match). Sem pessoas anonimizadas. Conta toques no botão (é um mínimo: não sabemos se a mensagem foi enviada, e sem JavaScript o
                toque não fica registado).
              </p>
            </>
          );
        })()}
      </Section>

      <Section n={4} title="Notas médias (1–7) por grupo" description="Média de cada pergunta de 1 (nada) a 7 (muito). As que vêm depois de &quot;conversaram?&quot; são só de quem conversou.">
        <Table head={['Pergunta', 'Compatível', 'Controlo']}>
          {scores(rows).map((s) => (
            <tr key={s.field}>
              <td className="px-2 py-1.5">{s.label}</td>
              <MeanCell s={s.compatible} />
              <MeanCell s={s.control} />
            </tr>
          ))}
        </Table>
      </Section>

      <Section n={5} title="Por categoria (H3)" description="Para cada categoria de interesses: satisfação e % de conversa quando o par partilha pelo menos um item dela, e quando não partilha.">
        <Table head={['Categoria', 'Satisfação com', 'Satisfação sem', 'Diferença', 'Conversa com', 'Conversa sem']}>
          {byCategory(rows).map((c) => (
            <tr key={c.category}>
              <td className="px-2 py-1.5">
                <details>
                  <summary className="cursor-pointer font-medium">{CATEGORY_LABEL[c.category]}</summary>
                  <ul className="mt-2 w-48 space-y-0.5 whitespace-normal text-xs sm:w-72">
                    {c.items
                      .filter((i) => i.satisfactionWith.n > 0)
                      .sort((a, b) => (b.difference ?? -Infinity) - (a.difference ?? -Infinity))
                      .map((i) => (
                        <li key={i.code}>
                          {interestLabel(i.code, 'pt')}: {num(i.satisfactionWith.value)} (n = {i.satisfactionWith.n}) vs{' '}
                          {num(i.satisfactionWithout.value)} (n = {i.satisfactionWithout.n}) → {signed(i.difference, 2)}
                        </li>
                      ))}
                  </ul>
                </details>
              </td>
              <MeanCell s={c.satisfactionWith} />
              <MeanCell s={c.satisfactionWithout} />
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{signed(c.difference, 2)}</td>
              <PctCell s={c.talkedWith} />
              <PctCell s={c.talkedWithout} />
            </tr>
          ))}
        </Table>
        <p className="text-xs text-midnight/60">&quot;Com&quot; = o match partilha pelo menos um item da categoria. Toque na categoria para ver o detalhe por item.</p>
      </Section>

      <Section n={6} title="Por segmento" description="Os mesmos números partidos pelo perfil de quem respondeu (idade, tempo na cidade, origem…).">
        <div className="flex flex-wrap gap-2 text-sm">
          {[
            ['todos', 'Todos'],
            ['compativel', 'Compatível'],
            ['controlo', 'Controlo'],
          ].map(([value, label]) => {
            const active = value === (segmentGroup === 'all' ? 'todos' : grupo);
            return (
              <Link
                key={value}
                href={link({ grupo: value }, '#segmentos')}
                className={`rounded-full border px-3 py-1 ${active ? 'border-violet bg-violet text-white' : 'border-midnight/15'}`}
              >
                {label}
              </Link>
            );
          })}
        </div>
        <div id="segmentos" className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
          {SEGMENTS.map(({ key, label }) => (
            <div key={key}>
              <h3 className="mb-1 text-sm font-semibold">{label}</h3>
              <Table head={['Valor', 'Contacto', 'Conversa', 'Satisfação']}>
                {segment(byGroup(rows, segmentGroup), key).map((s) => (
                  <tr key={s.value}>
                    <td className="px-2 py-1.5">
                      {SEGMENT_VALUE[key]?.[s.value] ?? s.value} <N n={s.n} />
                    </td>
                    <PctCell s={s.contact} />
                    <PctCell s={s.talked} />
                    <MeanCell s={s.satisfaction} />
                  </tr>
                ))}
              </Table>
            </div>
          ))}
        </div>
      </Section>

      <Section n={7} title="Dose-resposta (H2): satisfação por score de match" description={`Satisfação média (só quem conversou) consoante o score de match atual do par (compatível a partir de ${minScore}). Se a hipótese H2 estiver certa, sobe da esquerda para a direita.`}>
        {(() => {
          const d = doseResponse(rows);
          return (
            <>
              <DoseChart data={d.map((b) => ({ bucket: b.bucket, value: b.satisfaction.value }))} />
              <Table head={['Score de match', 'Satisfação média']}>
                {d.map((b) => (
                  <tr key={b.bucket}>
                    <td className="px-2 py-1.5">{b.bucket}</td>
                    <MeanCell s={b.satisfaction} />
                  </tr>
                ))}
              </Table>
            </>
          );
        })()}
      </Section>

      <Section n={8} title="Motivos, itens e respostas “outro”" description="Porque é que quem não contactou não o fez, os interesses mais escolhidos e o que as pessoas escreveram em &quot;Outro&quot;.">
        <div className="grid gap-4 lg:grid-cols-3 [&>*]:min-w-0">
          <div>
            <h3 className="mb-1 text-sm font-semibold">Motivos de não contacto</h3>
            <Table head={['Motivo', 'Comp.', 'Ctrl.']}>
              {whyNot(rows).map((w) => (
                <tr key={w.reason}>
                  <td className="px-2 py-1.5">{WHY_NOT_LABEL[w.reason] ?? w.reason}</td>
                  <PctCell s={w.compatible} />
                  <PctCell s={w.control} />
                </tr>
              ))}
            </Table>
            <p className="mt-1 text-xs text-midnight/60">Base: reviews sem contacto de cada grupo ({WHY_NOT.length} motivos).</p>
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold">Itens mais escolhidos</h3>
            <Table head={['Item', 'Pessoas']}>
              {topItems(live).map((i) => (
                <tr key={i.code}>
                  <td className="px-2 py-1.5">{interestLabel(i.code, 'pt')}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {i.count} <span className="text-xs text-midnight/50">({pct(i.share)})</span>
                  </td>
                </tr>
              ))}
            </Table>
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold">Respostas “outro”</h3>
            <ul className="max-h-72 space-y-1 overflow-y-auto text-sm">
              {otherAnswers(live).map((a, i) => (
                <li key={i}>
                  <span className="text-xs text-midnight/50">{CATEGORY_LABEL[a.category] ?? a.category}:</span> {a.text}
                </li>
              ))}
              {otherAnswers(live).length === 0 && <li className="text-midnight/50">—</li>}
            </ul>
          </div>
        </div>
      </Section>

      <Section n="8a" title="A ideia: gostam do conceito? Amizade ou encontros? Festa ao vivo?" description="Perguntas no fim de cada review, iguais para todos. Base: reviews que responderam (as anteriores a estas perguntas não contam).">
        {(() => {
          const c = conceptOpinion(rows);
          const cols = [c.all, c.compatible, c.control];
          const party = partyInterest(rows.map((r) => r.review));
          const interested = party.interested.flatMap((x) => {
            const p = personById.get(x.id);
            return p && p.active && !p.deleted_at ? [{ ...x, name: p.name, email: p.email }] : [];
          });
          return (
            <>
              <Table head={['', 'Todos', 'Compatível', 'Controlo']}>
                <tr>
                  <td className="px-2 py-1.5">Gosta do conceito</td>
                  {cols.map((x, i) => (
                    <PctCell key={i} s={x.likes} />
                  ))}
                </tr>
                {c.all.bestFor.map((b, k) => (
                  <tr key={b.option}>
                    <td className="px-2 py-1.5">Faz mais sentido para: {BEST_FOR_LABEL[b.option]}</td>
                    {cols.map((x, i) => (
                      <PctCell key={i} s={x.bestFor[k].share} />
                    ))}
                  </tr>
                ))}
              </Table>
              <div className="space-y-2">
                {(() => {
                const ps = personalityShares(rows.map((r) => r.review));
                return (
                  <p className="text-sm">
                    <b>Personalidade</b> (como se descrevem; uma resposta por pessoa, a mais recente):{' '}
                    {ps.people === 0
                      ? 'ainda sem respostas.'
                      : ps.options
                          .map((o) => `${PERSONALITY_LABEL[o.option]} ${Math.round((o.share ?? 0) * 100)}% (${o.count})`)
                          .join(' · ') + ` — ${ps.people} ${ps.people === 1 ? 'pessoa' : 'pessoas'}.`}
                  </p>
                );
              })()}
              <h3 className="text-sm font-semibold">Festa só para pessoas do BLOP, para testar ao vivo</h3>
                <p className="text-sm">
                  {party.people === 0
                    ? 'Ainda sem respostas.'
                    : `${party.people} ${party.people === 1 ? 'pessoa respondeu' : 'pessoas responderam'}: ${party.counts.yes} sim · ${party.counts.maybe} talvez · ${party.counts.no} não.`}
                </p>
                {interested.length > 0 && (
                  <>
                    <ul className="space-y-0.5 text-sm">
                      {interested.map((x) => (
                        <li key={x.id}>
                          {x.name} · {x.email ?? 'sem e-mail'} · {x.answer === 'yes' ? 'sim' : 'talvez'}
                        </li>
                      ))}
                    </ul>
                    <textarea
                      readOnly
                      rows={2}
                      aria-label="E-mails de quem respondeu sim ou talvez"
                      value={interested.flatMap((x) => (x.email ? [x.email] : [])).join(', ')}
                      className="w-full rounded-2xl border border-midnight/20 bg-white p-2 text-xs"
                    />
                  </>
                )}
                <p className="text-xs text-midnight/60">
                  Uma resposta por pessoa (a da review mais recente). A lista serve de lista de espera para uma festa, se avançarmos;
                  quem saiu do estudo não aparece.
                </p>
              </div>
            </>
          );
        })()}
      </Section>

      <Section
        n="8b"
        title="Lista de espera (pulseira e app BLOP)"
        description="Convite enviado por e-mail 5 dias depois do cadastro e botão na página dos matches. Conta a primeira vez que cada pessoa toca no link, por origem."
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Convites enviados', `${waitlist.invited}`],
            ['Pessoas que tocaram', `${waitlist.people}`],
            ['Pelo e-mail', `${waitlist.fromEmail}`],
            ['Pelo botão', `${waitlist.fromButton}`],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl bg-paper p-3">
              <p className="text-xs uppercase tracking-wide text-midnight/60">{label}</p>
              <p className="text-2xl font-bold tabular-nums">{value}</p>
            </div>
          ))}
        </div>
        <form action={waitlistPreview}>
          <button className="rounded-full border border-midnight/20 bg-white px-3 py-1 text-sm font-medium">
            Enviar e-mail de teste aos admins (PT e EN)
          </button>
        </form>
        <p className="text-xs text-midnight/60">
          Quem se inscreve de facto na lista de espera fica no serviço da lista (fora do BLOP Match); aqui só contamos os toques. Alguns filtros de e-mail empresariais abrem os links sozinhos, o que pode aumentar um pouco o número &quot;Pelo e-mail&quot;.
        </p>
      </Section>

      <Section
        n="8c"
        title="Convidar a lista de espera para o teste"
        description="Envia um convite (em inglês, com o português por baixo) para experimentarem o BLOP Match. Um e-mail por pessoa: ninguém vê os endereços dos outros."
      >
        <p className="text-sm">
          Já convidados: <b className="tabular-nums">{await invitedCount()}</b>. Quem já foi convidado, já participa ou está banido é
          saltado, por isso podes colar a lista inteira outra vez.
        </p>
        <form action={invite} className="space-y-2">
          <textarea
            name="emails"
            rows={5}
            placeholder="Um e-mail por linha (ou separados por vírgulas)"
            className="w-full rounded-2xl border border-midnight/20 bg-white p-3 text-sm"
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="confirm" required /> Confirmo que quero enviar o convite a estes endereços
          </label>
          <div className="flex flex-wrap gap-2">
            <button name="mode" value="send" className="rounded-full bg-violet px-4 py-2 text-sm font-semibold text-white">
              Enviar convites
            </button>
            <button name="mode" value="preview" formNoValidate className="rounded-full border border-midnight/20 bg-white px-4 py-2 text-sm font-medium">
              Enviar teste aos admins
            </button>
          </div>
        </form>
      </Section>

      {await (async () => {
        const audience = await v2InviteAudience();
        return (
          <Section
            n="8d"
            title="Convidar a v1 para a 2.ª ronda"
            description="E-mail (na língua de cada pessoa) para quem participou na v1 e continua no estudo: novidades, o jogo da password e o link para rever o perfil e escolher a password. Só sai quando carregas no botão; cada pessoa recebe-o uma vez."
          >
            <p className="text-sm">
              Por convidar: <b className="tabular-nums">{audience.pending.length}</b> · já convidados: <b className="tabular-nums">{audience.invited}</b>
            </p>
            <form action={v2Invite} className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="confirm" required /> Confirmo que quero enviar o convite a {audience.pending.length}{' '}
                {audience.pending.length === 1 ? 'pessoa' : 'pessoas'} da v1
              </label>
              <div className="flex flex-wrap gap-2">
                <button name="mode" value="send" className="rounded-full bg-violet px-4 py-2 text-sm font-semibold text-white">
                  Enviar convites
                </button>
                <button name="mode" value="preview" formNoValidate className="rounded-full border border-midnight/20 bg-white px-4 py-2 text-sm font-medium">
                  Enviar teste aos admins
                </button>
              </div>
            </form>
          </Section>
        );
      })()}

      {await (async () => {
        const counts = await campaignCounts();
        return (
          <Section
            n="8e"
            title="Enviar um e-mail a uma lista"
            description="Escolhe o e-mail, cola os endereços (um por linha ou separados por vírgulas) e envia. Um e-mail por pessoa: ninguém vê os outros endereços. Cada endereço recebe cada e-mail uma vez só, mesmo que voltes a colá-lo; endereços banidos são saltados. As respostas vão para founders@meetblop.com."
          >
            <ul className="space-y-1 text-sm">
              {CAMPAIGNS.map((c) => (
                <li key={c.id}>
                  <b>{c.title}</b> · assunto “{c.subject}” · já enviado a <b className="tabular-nums">{counts[c.id] ?? 0}</b> ·{' '}
                  <a href={`/admin/campanha/${c.id}`} target="_blank" className="text-violet underline">
                    ver o e-mail
                  </a>
                </li>
              ))}
            </ul>
            <form action={campaign} className="space-y-2">
              <select name="campaign" className="w-full rounded-2xl border border-midnight/20 bg-white p-2 text-sm" defaultValue={CAMPAIGNS[0].id}>
                {CAMPAIGNS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              <textarea
                name="emails"
                rows={5}
                placeholder="Um e-mail por linha (ou separados por vírgulas)"
                className="w-full rounded-2xl border border-midnight/20 bg-white p-3 text-sm"
              />
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="confirm" required /> Confirmo que quero enviar este e-mail a estes endereços
              </label>
              <div className="flex flex-wrap gap-2">
                <button name="mode" value="send" className="rounded-full bg-violet px-4 py-2 text-sm font-semibold text-white">
                  Enviar
                </button>
                <button name="mode" value="preview" formNoValidate className="rounded-full border border-midnight/20 bg-white px-4 py-2 text-sm font-medium">
                  Enviar teste
                </button>
              </div>
              <label className="block space-y-1 text-sm">
                <span className="text-midnight/70">
                  Teste para (opcional; vazio = admins). Para medir o risco de spam, abre mail-tester.com, copia o endereço que mostra,
                  cola-o aqui, carrega em &quot;Enviar teste&quot; e volta ao mail-tester para ver a nota.
                </span>
                <input name="testTo" type="email" placeholder="test-xxxx@srv1.mail-tester.com" className="w-full rounded-2xl border border-midnight/20 bg-white p-2 text-sm" />
              </label>
            </form>
          </Section>
        );
      })()}

      {(() => {
        // People who want to join the participants' WhatsApp group (asked in the experience review).
        const wanted = experiences
          .filter((e) => e.whatsapp_group === 'yes' || e.whatsapp_group === 'maybe')
          .map((e) => ({ e, p: personById.get(e.participant_id) }))
          .filter((x) => x.p && !x.p.deleted_at);
        // Answered the experience review before the question existed: still in the study, with an e-mail.
        const notAsked = experiences
          .filter((e) => e.whatsapp_group == null)
          .map((e) => personById.get(e.participant_id))
          .filter((p) => p && p.active && !p.deleted_at && !p.is_ghost && p.email)
          .map((p) => p!.email!);
        return (
          <Section
            n="8f"
            title="Grupo de WhatsApp dos participantes"
            description="Quem respondeu Sim ou Talvez na avaliação da experiência. Por agora a equipa adiciona estas pessoas ao grupo à mão."
          >
            {notAsked.length > 0 && (
              <div className="space-y-1 rounded-2xl bg-paper p-3 text-sm">
                <p>
                  <b className="tabular-nums">{notAsked.length}</b> {notAsked.length === 1 ? 'pessoa respondeu' : 'pessoas responderam'} à
                  avaliação da experiência antes desta pergunta existir. E-mails para colar na secção 8e quando quiseres convidá-las:
                </p>
                <textarea readOnly rows={3} value={notAsked.join('\n')} className="w-full rounded-xl border border-midnight/15 bg-white p-2 text-xs" />
              </div>
            )}
            {wanted.length === 0 ? (
              <p className="text-sm text-midnight/60">Ainda ninguém pediu para entrar.</p>
            ) : (
              <Table head={['Nome', 'WhatsApp', 'Resposta', 'Quando']}>
                {wanted.map(({ e, p }) => (
                  <tr key={e.participant_id}>
                    <td className="px-2 py-1.5">{p!.name}</td>
                    <td className="px-2 py-1.5 tabular-nums">{p!.whatsapp ?? '—'}</td>
                    <td className="px-2 py-1.5">{e.whatsapp_group === 'yes' ? 'Sim' : 'Talvez'}</td>
                    <td className="px-2 py-1.5">{new Date(e.created_at).toLocaleDateString('pt-PT')}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Section>
        );
      })()}

      <Section n={9} title="Tabelas brutas (CSV)" description="Os dados completos para abrir no Excel ou noutra ferramenta (respeitam o filtro Reais/Seed/Tudo).">
        <div className="flex flex-wrap gap-2">
          {[
            ['participantes', `Participantes (${participants.length})`],
            ['matches', `Matches (${matches.length})`],
            ['reviews', `Reviews (${reviews.length})`],
            ['palpites', `Palpites da password (${guesses.length})`],
            ['experiencia', `Avaliação da experiência (${experiences.length})`],
          ].map(([table, label]) => (
            <a key={table} href={`/admin/export/${table}?dados=${mode}`} className="rounded-full bg-violet px-4 py-2 text-sm font-semibold text-white">
              ⬇ {label}
            </a>
          ))}
        </div>
        <p className="text-xs text-midnight/60">Cada review inclui os dados do match e do perfil de quem respondeu. Palpites: cada tentativa do jogo da password (v2). Experiência: a avaliação do BLOP, uma vez por pessoa (desde 18/11/2026; nas estatísticas, as respostas entram nas reviews dessa pessoa).</p>
      </Section>

      <section id="alertas">
        <Section n={10} title={`Alertas de conteúdo (${openFlags.length} por ver)`} description="Nomes e textos que a verificação automática (IA) marcou. Os de perfis novos também estão na aba Verificação (esses perfis só entram no matching depois de aprovados); os comentários de reviews só avisam.">
          {openFlags.length === 0 && <p className="text-sm text-midnight/60">Nenhum alerta por ver.</p>}
          <ul className="space-y-3">
            {openFlags.map((f) => (
              <li key={f.id} className="space-y-1 rounded-2xl border border-midnight/10 p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`rounded-full px-2 py-0.5 font-semibold ${f.status === 'flagged' ? 'bg-pink/60' : 'bg-midnight/10'}`}>
                    {f.status === 'flagged' ? (FLAG_CATEGORY[f.category ?? ''] ?? f.category ?? 'marcado') : 'por verificar'}
                  </span>
                  <span className="text-midnight/60">{flagField(f.field)}</span>
                  <span className="text-midnight/60">· {personById.get(f.participant_id)?.name ?? '—'}</span>
                  <span className="text-midnight/60">· {new Date(f.created_at).toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon' })}</span>
                </div>
                <p className="whitespace-pre-wrap break-words rounded-xl bg-paper p-2 text-sm">{f.text}</p>
                {f.reason && <p className="text-sm text-midnight/70">{f.reason}</p>}
                <div className="flex flex-wrap items-start gap-2">
                  <form action={resolveFlag}>
                    <input type="hidden" name="id" value={f.id} />
                    <button className="rounded-full border border-midnight/20 px-3 py-1 text-sm font-medium">Marcar como visto</button>
                  </form>
                  {(() => {
                    const person = personById.get(f.participant_id);
                    return person && !person.is_seed && person.email && !isAdminEmail(person.email) ? (
                      <BanForm participantId={person.id} name={person.name} />
                    ) : null;
                  })()}
                </div>
              </li>
            ))}
          </ul>
          {doneFlags.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-midnight/60">Últimos vistos ({doneFlags.length})</summary>
              <ul className="mt-2 space-y-1">
                {doneFlags.map((f) => (
                  <li key={f.id} className="break-words text-midnight/60">
                    {flagField(f.field)} · {personById.get(f.participant_id)?.name ?? '—'}: {f.text}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Section>
      </section>
    </div>
  );
}
