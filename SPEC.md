# BLOP Match — Especificação do experimento de compatibilidade

Plataforma web simples para testar se interesses em comum aumentam a interação entre desconhecidos. Sem hardware. As pessoas recebem um link, fazem login, criam o perfil, recebem matches por e-mail, contactam-se por WhatsApp/Instagram e, 2 dias depois, avaliam cada interação. Um painel admin compara matches compatíveis com matches de controlo.

Prazo: em produção até domingo, 25 de outubro de 2026.

---

## 1. Decisões fechadas

| Tema | Decisão |
| --- | --- |
| Propósito | Só amizade (comunicado na divulgação). Sem campo de intenção. |
| Idioma | Inglês por padrão, português opcional (seletor EN/PT em todas as páginas). E-mails no idioma do perfil. |
| Login | Supabase Auth: Google (principal) e magic link por e-mail (alternativa). Sem senhas. |
| Contactos | E-mail (só avisos da plataforma); WhatsApp e Instagram visíveis apenas aos matches. |
| Compatibilidade | Escondida. O participante nunca vê o score nem sabe se o match é de controlo. |
| Matching | Solto, ao nível do item (ex.: `music_rock`). Sem restrição de cidade. |
| Controlo | Cada pessoa: até 3 matches compatíveis + 1 de controlo. |
| Review | Abre 2 dias após o match (`REVIEW_DELAY_DAYS`, padrão 2). Na véspera (dia 1) há um e-mail "Já falaste com o teu match?"; lembrete da review 3 dias depois do pedido (dia 5). |
| Escalas | 1–7 sempre que possível (1 = not at all, 7 = very much). |
| Admin | Em português, restrito a `ADMIN_EMAILS`. |

---

## 2. Stack

- Next.js 15 (App Router) + TypeScript + Tailwind CSS
- Supabase: Postgres + Auth (Google + magic link) + RLS. Usar `@supabase/ssr`.
- SMTP (Gmail com senha de app; trocável por domínio próprio) + nodemailer + React Email para e-mails
- Vercel para hosting + Vercel Cron (1x por dia)
- i18n próprio: `lib/i18n/en.ts`, `lib/i18n/pt.ts`, idioma guardado em cookie e no perfil
- Testes: Vitest para `lib/matching.ts` e `lib/stats.ts`

### Variáveis de ambiente
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
ANTHROPIC_API_KEY=
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=
SMTP_PASS=
EMAIL_FROM="BLOP Match <you@gmail.com>"
NEXT_PUBLIC_SITE_URL=
CRON_SECRET=
ADMIN_EMAILS=email1@x.com,email2@x.com
ADMIN_ACCESS_TOKEN=
REVIEW_DELAY_DAYS=2
REMINDER_DELAY_DAYS=3
MAX_COMPATIBLE=3
MAX_CONTROL=1
MIN_SHARED_COMPATIBLE=9
```

---

## 3. Páginas e fluxo

| Rota | Acesso | Conteúdo |
| --- | --- | --- |
| `/` | Público | Onboarding: o que é, o que se espera (contactar os matches, conversar, avaliar após 2 dias), duração, privacidade. Botão "Join the experiment". |
| `/login` | Público | "Continue with Google" e "Email me a sign-in link". |
| `/join` | Logado, sem perfil | Formulário de perfil (ver 4). |
| `/me` | Logado, com perfil | Lista de matches + estado da review de cada um. Sem matches: "We'll email you as soon as you get a match." Link "Leave the study". |
| `/me/review/[matchId]` | Logado, participante do match | Formulário de review. Bloqueado até `created_at + REVIEW_DELAY_DAYS`, mostrando a data de abertura. |
| `/privacy` | Público | Texto RGPD (ver 9). |
| `/admin` | `ADMIN_EMAILS` (login normal) ou link de acesso | Painel (ver 8). Em português. |
| `/admin/acesso/<token>` | Quem tem o link | Link partilhado com a equipa: valida `ADMIN_ACCESS_TOKEN` (≥ 32 caracteres), grava um cookie assinado (30 dias) e redireciona para `/admin`. Trocar o token invalida todos os acessos. |
| `/api/cron` | Header `Authorization: Bearer CRON_SECRET` | Rotina diária (ver 6). |

Regras de navegação: um logado sem perfil vai para `/join`; um logado com perfil vai para `/me`.

Cartão de match em `/me`: BLOP da outra pessoa, primeiro nome, até 3 chips dos itens partilhados (ou "Get to know each other!" se nenhum) e o estado da review ("Rate this interaction" ativo só depois do prazo, ou "Reviewed ✓"). Tocar no cartão abre `/me/match/[matchId]` (a "cheat sheet"): "Blop found someone you should meet", BLOP grande, "Nome, idade" (perfis antigos sem idade mostram a faixa), "Based in <cidade>", cartão "Wants to talk about" com o texto da pessoa (icebreaker), caixa "Your common ground" com os itens partilhados, "Also likes…" com os outros interesses, botão WhatsApp (`https://wa.me/<número só com dígitos>?text=<mensagem>`, com uma mensagem pré-preenchida no idioma de quem envia: saudação com os primeiros nomes e só o que a outra pessoa quer falar, para a conversa começar nesse tema (se o tema for um interesse que quem envia também marcou, acrescenta "eu também gosto de …"); perfis sem tema usam até 3 interesses em comum; `lib/icebreaker.ts`) e botão Instagram (`https://instagram.com/<handle sem @>`). Nunca mostrar score, tipo do match ou o e-mail da outra pessoa.

Avatar BLOP: cada pessoa tem um BLOP (imagens em `public/blop/<categoria>.webp`, `components/Blop.tsx`) vestido para a categoria em que tem mais interesses (`lib/avatar.ts`); sem categoria mostra o BLOP simples (`plain.webp`). Há uma imagem para cada uma das 8 categorias.

Todo o design é mobile-first, simples e limpo, com botões grandes.

---

## 4. Perfil

Campos (todos obrigatórios, exceto "outro"):

- `name` (primeiro nome)
- `whatsapp`: seletor de país (Portugal e Brasil no topo) + número com máscara ao escrever; tem de ser um telemóvel válido desse país (`lib/phone.ts`, libphonenumber-js `mobile`); gravado em E.164
- `instagram` (handle, sem @), **opcional**: sem Instagram não há botão de Instagram para os matches nem pergunta de Instagram na review
- `city` (texto livre)
- `lang` (`en` | `pt`)
- `age`: número inteiro de 18 a 99 (campo numérico); `age_range` (`18-24` | `25-30` | `31-35` | `36+`) é derivado e gravado para a análise
- `time_in_city`: `lt6m` | `6-24m` | `2y+` | `always`
- `origin`: `this_city` | `same_country` | `other_country`
- `gender` (opcional, desde nov 2026): `woman` | `man` | `non_binary` | `undisclosed`; vazio = null. `gender_estimate` (`woman` | `man` | `unclear`): estimado pela equipa a partir do primeiro nome para quem não foi perguntado; só para análise, nunca mostrado.
- `interests`: sem mínimo por categoria (uma categoria pode ficar vazia), no máximo 5 por categoria, pelo menos 10 no total em pelo menos 3 categorias (validar no cliente e no servidor; contador global no formulário)
- `other_text`: um campo livre opcional por categoria (não entra no matching)
- "What I want to talk about" (icebreaker mostrado aos matches, obrigatório no cadastro, não editável depois, não entra no matching): **exatamente um** de `talk_about_code` (um dos interesses que a pessoa marcou) ou `talk_about` (texto livre, até 140 caracteres numa linha)
- `consent`: checkbox obrigatória: "I agree to share my first name, age, city, interests, what I want to talk about, WhatsApp and Instagram (if given) with my matches, and to take part in this research study. I am 18 or older." + link para `/privacy`

Os interesses são chips clicáveis agrupados por categoria, com um contador "n/5" por categoria e um contador geral fixo ("X escolhidos · pelo menos 10 em 3+ categorias").

### Catálogo de interesses (`lib/interests.ts`)

Formato: `{ code, category, en, pt }`. As 8 categorias, por esta ordem: `music`, `sports` (praticar ou acompanhar), `fitness` (atividade física), `movies` (filmes e séries, por género), `animals`, `food` (cozinhas sempre com "food"/"Comida …"), `activities` (o que gosta de fazer/sair) e `hobbies` (o que pratica). Prefixos: `music_`, `sports_`, `fit_`, `movies_`, `animals_`, `food_`, `act_`, `hob_`. Rótulos curtos, sem parênteses.

**music:** music_rock Rock/Rock · music_pop Pop/Pop · music_indie Indie/Indie · music_electronic Electronic/Eletrónica · music_techno Techno & House/Techno e House · music_hiphop Hip-hop & Rap/Hip-hop e Rap · music_rnb R&B & Soul/R&B e Soul · music_reggae Reggae/Reggae · music_latin Reggaeton & Latin/Reggaeton e Latina · music_afro Kizomba & Afrobeats/Kizomba e Afrobeats · music_funk Funk/Funk · music_sertanejo Sertanejo/Sertanejo · music_mpb MPB/MPB · music_samba Samba & Pagode/Samba e Pagode · music_fado Fado/Fado · music_jazz Jazz & Blues/Jazz e Blues · music_metal Metal/Metal · music_classical Classical/Clássica · music_kpop K-pop/K-pop · music_lofi Lo-fi/Lo-fi

**sports:** sports_football Football/Futebol · sports_basketball Basketball/Basquetebol · sports_volleyball Volleyball/Voleibol · sports_tennis Tennis/Ténis · sports_padel Padel/Padel · sports_surf Surf/Surf · sports_martial Martial arts/Artes marciais · sports_boxing Boxing/Boxe · sports_motorsport Formula 1 & motorsport/Fórmula 1 e desportos motorizados · sports_handball Handball/Andebol · sports_rugby Rugby/Râguebi · sports_skate Skateboarding/Skate

**fitness:** fit_gym Gym/Ginásio · fit_running Running/Corrida · fit_cycling Cycling/Ciclismo · fit_swimming Swimming/Natação · fit_yoga Yoga & Pilates/Yoga e Pilates · fit_climbing Climbing/Escalada · fit_crossfit CrossFit/CrossFit · fit_walking Walking/Caminhadas · fit_calisthenics Calisthenics/Calistenia

**movies:** movies_comedy Comedy/Comédia · movies_drama Drama/Drama · movies_thriller Thriller & suspense/Thriller e suspense · movies_horror Horror/Terror · movies_romcom Romantic comedy/Comédia romântica · movies_scifi Sci-fi/Ficção científica · movies_fantasy Fantasy/Fantasia · movies_action Action/Ação · movies_docs Documentaries/Documentários · movies_anime Anime & animation/Anime e animação · movies_truecrime True crime/True crime · movies_kdrama K-dramas/K-dramas · movies_reality Reality shows/Reality shows

**animals:** animals_dogs Dogs/Cães · animals_cats Cats/Gatos · animals_wildlife Wildlife/Animais selvagens · animals_birds Birds/Aves · animals_horses Horses/Cavalos · animals_marine Marine life/Vida marinha · animals_reptiles Reptiles/Répteis · animals_rodents Rabbits & rodents/Coelhos e roedores

**food:** food_japanese Japanese food/Comida japonesa · food_italian Italian food/Comida italiana · food_brazilian Brazilian food/Comida brasileira · food_portuguese Portuguese food/Comida portuguesa · food_mexican Mexican food/Comida mexicana · food_indian Indian food/Comida indiana · food_chinese Chinese food/Comida chinesa · food_thai Thai food/Comida tailandesa · food_middleeastern Middle Eastern food/Comida do Médio Oriente · food_veggie Vegetarian & vegan food/Comida vegetariana e vegana · food_seafood Seafood/Marisco e peixe · food_burgers Burgers/Hambúrgueres · food_street Street food/Comida de rua · food_desserts Desserts & pastries/Doces e pastelaria · food_brunch Coffee & brunch/Café e brunch · food_wine Wine/Vinho · food_craftbeer Craft beer/Cerveja artesanal · food_cocktails Cocktails/Cocktails

**activities:** act_hiking Hiking & nature/Trilhos e natureza · act_beach Beach/Praia · act_travel Travel/Viajar · act_bars Bars/Bares · act_clubbing Clubbing/Discoteca · act_concerts Concerts & festivals/Concertos e festivais · act_stayin Staying in/Ficar em casa · act_gamenights Game nights/Noites de jogos · act_dinners Dinners out/Jantares fora · act_terraces Terraces & cafés/Esplanadas e cafés · act_museums Museums & exhibitions/Museus e exposições · act_theatre Theatre & stand-up/Teatro e stand-up · act_picnics Picnics & parks/Piqueniques e parques · act_roadtrips Road trips/Road trips · act_volunteer Volunteering/Voluntariado

**hobbies:** hob_cooking Cooking/Cozinhar · hob_knitting Knitting & crochet/Tricô e crochet · hob_dancing Dancing/Dançar · hob_instrument Playing an instrument/Tocar um instrumento · hob_singing Singing/Cantar · hob_photo Photography/Fotografia · hob_videogames Video games/Videojogos · hob_boardgames Board games/Jogos de tabuleiro · hob_reading Reading/Leitura · hob_writing Writing/Escrita · hob_drawing Drawing & painting/Desenho e pintura · hob_crafts Crafts & DIY/Artesanato e DIY · hob_gardening Gardening & plants/Jardinagem e plantas · hob_languages Learning languages/Aprender idiomas · hob_pottery Pottery/Cerâmica

---

## 5. Algoritmo de matching (`lib/matching.ts`)

Funções puras e testadas; a persistência fica num serviço separado.

```
score(A, B) = |I_A ∩ I_B| / |I_A ∪ I_B|        // Jaccard sobre todos os itens
shared(A, B) = I_A ∩ I_B
sharedByCategory(A, B) = { music: n, sports: n, fitness: n, movies: n, animals: n, food: n, activities: n, hobbies: n }
```

**Score v2 (`matchScore`, desde 18/11/2026; antes era o Jaccard acima, que continua a existir para a análise da v1).** Na v1 (34 reviews, exploratório), o número de interesses em comum quase não distinguia os matches achados interessantes (cada pessoa escolhe ~22), mas o *tipo* de interesse sim; o sinal mais forte foi o tema de conversa de uma pessoa estar nos interesses da outra. Por isso:
- cada interesse em comum vale `peso da categoria × (1 + bónus de raridade)`. Pesos: música 1,5 · animais 1,5 · fitness 1,25 · desporto, filmes, hobbies, comida 1 · atividades 0,5 (comida 1: no interesse à primeira vista saiu abaixo, mas na satisfação de quem conversou saiu acima; fica neutra). Raridade (parte das pessoas, v1 + v2, que escolheu o item): +2 abaixo de 15%, +1 abaixo de 30%;
- **+6 quando o tema de conversa de uma pessoa (`talk_about_code`) é um dos interesses da outra**, em cada sentido: o maior bónus (um item sozinho vale no máximo 4,5);
- **o score decide a compatibilidade na v2**: compatível com score `>= MIN_SCORE_COMPATIBLE` (14 por omissão: nos dados da v1, só ~1 em cada 5 pares elegíveis chega lá, mais exigente do que a régua antiga, ~1 em 4); entre esses, escolhe-se o maior score. Controlo: abaixo de 14, de preferência com 0 interesses em comum, senão o menor score. É o `score` gravado no match. Na análise (`analysisGroup`), os matches da v2 agrupam-se por este score e os da v1 pela régua de pontos abaixo (que se mantém para eles).
- **Idade:** na v2 não há matches (compatíveis ou de controlo) com mais de `MAX_AGE_GAP` anos de diferença (5 por omissão; idade desconhecida não bloqueia). **Língua:** só pessoas com o mesmo `lang`. As duas regras valem igual para os dois grupos, para a comparação H1 continuar justa.

`runMatchingFor(person)`:
1. Candidatos = participantes `active = true`, ≠ pessoa, sem match existente com ela, e com vagas no tipo pretendido. Vagas de cada pessoa: até `MAX_COMPATIBLE` compatíveis e `MAX_CONTROL` de controlo.
2. Vagas a preencher na pessoa: a lista de tipos em falta (ex.: `[compatible, compatible, compatible, control]`) é **embaralhada**, para que o controlo não seja sempre o último.
3. Para cada vaga:
   - **compatible:** candidatos com pontos de compatibilidade `>= MIN_SHARED_COMPATIBLE` (1 por interesse em comum + 1 se a diferença de idade for de até 5 anos) e vaga compatível livre; escolher o maior score (desempate: idade mais próxima, depois quem tem menos matches, depois quem é mais antigo; idade desconhecida fica por último).
   - **control:** candidatos com `|shared| = 0` e vaga de controlo livre; escolher ao acaso. Se não houver ninguém com 0, escolher o de menor score entre quem fica abaixo da régua em pontos (desempate: menos matches, depois mais antigo; a idade não conta no controlo). Grava-se sempre o `shared_count` real.
   - Sem candidato: a vaga fica livre para o próximo perfil ou cron (não se força um match só para preencher a quota).
   - **Na análise** (`/admin`, CSV), o grupo de cada match é recalculado pela régua atual: compatível se os pontos (`shared_count` + 1 se idade a até 5 anos) `>= MIN_SHARED_COMPATIBLE`, controlo abaixo disso; os pontos vão no CSV (`points`). O `type` gravado continua a contar para as vagas e aparece no CSV como `assigned_type`.
4. Cada match criado é um registo por par (`a_id < b_id`), com `type`, `score`, `shared_items`, `shared_by_category` e `shared_count`, gravados no momento (snapshot). Conta na vaga do mesmo tipo das duas pessoas.
5. Envia o e-mail "new match" às duas pessoas.

Corre quando um perfil é criado e no cron diário, para todas as pessoas com vagas (ordenadas da mais antiga para a mais recente). Tem de ser idempotente: não pode criar pares duplicados (constraint `unique(a_id, b_id)`).

Testes obrigatórios: score correto; nunca há pares duplicados; respeita os limites por tipo; o controlo prefere 0 partilhados; uma pessoa inativa nunca entra.

---

## 6. E-mails e cron

Todos os e-mails estão em EN/PT conforme `participants.lang`, com um botão principal. Cada envio fica registado em `email_log` para evitar duplicados.

| Tipo (`kind`) | Quando | Conteúdo |
| --- | --- | --- |
| `welcome` | Perfil criado | Obrigado, o que esperar, link para `/me` |
| `new_match` | Match criado | "You have a new match!" + link para `/me` (sem contactos no e-mail) |
| `match_nudge` | Cron: match com ≥ 1 dia e ainda antes do pedido de review, a outra pessoa ainda no estudo, sem review | "Já falaste com X?": um interesse em comum para começar e aviso de que o pedido de review chega no dia seguinte |
| `review_open` | Cron: match com ≥ `REVIEW_DELAY_DAYS` dias, sem pedido enviado a essa pessoa | Link para `/me/review/<matchId>` |
| `review_reminder` | Cron: ≥ `REMINDER_DELAY_DAYS` dias após `review_open`, sem review | Um único lembrete |

`/api/cron` (de hora a hora das 08:00 às 21:00 UTC pelo `pg_cron` do Supabase, migração 0021; o cron diário da Vercel às 09:00 UTC fica como reserva): 1) matching para quem tem vagas; 2) `match_nudge`; 3) `review_open`; 4) `review_reminder`. A resposta é um JSON com as contagens.

---

## 7. Review (`/me/review/[matchId]`)

Uma review por pessoa por match. É um formulário de um só ecrã, com as perguntas a aparecerem conforme as respostas. Escalas 1–7 em 7 botões grandes, com os rótulos "Not at all" (1) e "Very much" (7).

| Campo | Pergunta (EN) | Tipo | Mostrar se |
| --- | --- | --- | --- |
| `contacted` | Did you two get in touch? | sim/não | sempre |
| `interest_1_7` | How interesting did this match seem to you? | 1–7 | sempre |
| `who_first` | Who reached out first? | `me` / `them` | contacted = sim |
| `comfort_1_7` | How comfortable did you feel reaching out (or being contacted)? | 1–7 | contacted = sim |
| `why_not` | What stopped you? | `no_time` / `not_interested` / `no_reply` / `shy` / `other` | contacted = não |
| `talked` | Did you have a real conversation? | sim/não | contacted = sim |
| `flow_1_7` | How well did the conversation flow? | 1–7 | talked = sim |
| `common_ground_1_7` | How much did you feel you had in common? | 1–7 | talked = sim |
| `satisfaction_1_7` | Overall, how satisfied are you with this interaction? | 1–7 | talked = sim |
| `meet_again_1_7` | How likely are you to talk or meet again? | 1–7 | talked = sim |
| `met` | Did you meet in person? | `yes` / `planned` / `no` | talked = sim |
| `ig_follow` | Do you follow each other on Instagram now? | `me` / `them` / `both` / `none` | as duas pessoas têm Instagram |
| `likes_concept` | Do you like the idea of meeting people through shared interests like this? | sim/não | sempre |
| `best_for` | Do you think this idea works better for… | `friendship` / `dating` / `both` | sempre |
| `personality` | Would you say your personality is more introverted or extroverted? | `introvert` / `extrovert` / `both` | sempre |
| `party_interest` | If we organised a party just for BLOP users, to try this in person, would you be interested? | `yes` / `maybe` / `no` | sempre |
| `comment` | Anything else? | texto, opcional | sempre |

As três últimas (`likes_concept`, `best_for`, `party_interest`) aparecem no admin no bloco 8a (% que gosta do conceito e para que faz mais sentido, por grupo; e quem teria interesse numa festa ao vivo, com nome e e-mail, como lista de espera) e nos CSV.

Derivado: `next_step = meet_again_1_7 >= 5 OR met IN ('yes','planned')`.

---

## 8. Painel admin (`/admin`, em português)

A lógica de cálculo fica em `lib/stats.ts` (funções puras com testes). Cada percentagem ou média mostra o **n** ao lado. Unidade de análise: a review (uma pessoa a avaliar um match; cada match dá até 2 reviews). Percentagens sobre todas as reviews do grupo (`talked` nulo conta como "não"); médias ignoram respostas em falta. As metas comparam valores sem arredondar. Taxa de resposta = reviews de matches já abertos ÷ (2 × matches já abertos). H3: reviews dos dois grupos; só contam categorias com n ≥ 15 com e sem item partilhado; o valor é a maior diferença (com sinal); se nenhuma categoria tiver esse n, a maior entre as que têm ≥ 3 de cada lado, como "Indicativo". H2 e a dose-resposta usam os pontos de compatibilidade (interesses em comum + 1 se a idade for próxima). Cada valor das hipóteses mostra o intervalo de confiança de 95% (Welch para médias, aproximação normal para proporções, Wilson para H0, Fisher z para ρ). Usar gráficos simples (Recharts) e tabelas.

No topo, um filtro **Reais / Seed / Tudo** (`?dados=`, padrão Reais) aplica-se a todos os blocos e às exportações CSV (com colunas `is_seed`); enquanto houver seed, um aviso lembra de o limpar antes de divulgar.

Abas: **Painel**, **Verificação** (`/admin/verificacao`: "Perfis por verificar" — perfis novos em que a IA marcou o nome ou os textos, ou falhou — com Aprovar, Verificar de novo e Banir; "Denúncias por ver" com Arquivar e Banir) e **Participantes** (`/admin/participantes`: cada pessoa com perfil, contactos, estado e os seus matches — com quem, compatível/controlo, itens em comum, review de cada lado e toques; pesquisa por nome/e-mail; em cada match ainda por avaliar, o botão "Abrir avaliação agora" recua a data do match para a review abrir já e envia o e-mail de review às duas pessoas — atalho para testers). No painel, "Como ler este painel" (definições: compatível, controlo, review, n, p.p., ρ, indicativo e IC 95%) e uma linha de descrição em cada bloco; cada hipótese diz em linguagem simples o que testa e como se calcula.

1. **Amostra** (primeiro bloco): participantes (ativos), matches (compatível/controlo), matches por pessoa (média e 0/1/2/3/4+), reviews e taxa de resposta; composição em % por faixa etária, tempo na cidade, origem, cidade, idioma, género declarado e género estimado pelo nome; % de matches com ≥ 1 item em comum por categoria e com o mesmo perfil por característica, compatível vs controlo. Base: pessoas não anonimizadas e os matches entre elas.
2. **Placar das hipóteses:** um cartão por hipótese com o valor atual, o IC 95%, a meta e o estado: "Acima da meta", "Abaixo da meta", "Indicativo (amostra pequena)" quando algum grupo tem n < 15 (com o lado da meta em que está) ou "Sem dados".

| # | Métrica | Meta |
| --- | --- | --- |
| H0 | % de reviews com `contacted` = sim (total) | ≥ 40% |
| H1 | % `talked` compatível − % `talked` controlo; e satisfação média compatível − controlo | ≥ 15 p.p. e ≥ 1,0 ponto |
| H2 | Spearman ρ entre `shared_count` e `satisfaction_1_7` | ≥ 0,3 |
| H3 | Maior diferença de satisfação média (com item partilhado na categoria − sem), entre categorias | ≥ 0,75 ponto |
| H4 | `common_ground_1_7` compatível − controlo | ≥ 1,0 ponto |

3. **Funil por grupo:** match → contacto → conversa → próximo passo → encontro (sim/combinado), em % lado a lado para compatível e controlo.
4. **Notas médias 1–7 por grupo:** interesse, conforto, fluidez, coisas em comum, satisfação, vontade de repetir.
5. **Por categoria (H3):** para cada categoria, satisfação média e % de conversa com vs. sem item partilhado nessa categoria, ordenadas pela diferença. Expandir para mostrar o detalhe por item.
6. **Por segmento:** contacto, conversa e satisfação cortados por `age_range`, `time_in_city`, `origin`, `city` e `lang`, com filtro de grupo (todos / compatível / controlo).
7. **Dose-resposta (H2):** satisfação média por pontos de compatibilidade (0–6, 7–8, 9–10, 11–12, 13+; compatível a partir de 9).
8. **Motivos de não contacto** (`why_not`) por grupo; **itens mais escolhidos**; respostas "outro".
9. **Tabelas brutas** com exportação CSV: participantes, matches e reviews (cada review junta os dados do match e do perfil de quem respondeu).
10. **Alertas de conteúdo** (`content_flags`): textos livres marcados pela verificação automática (ou que ficaram por verificar), com campo, categoria, razão e o texto; botão "marcar como visto" (`resolved_at`). Mostrar o texto e a razão só como texto.
11. **Cliques nos botões de contacto** (mostrado logo a seguir ao funil, como "3b"; `contact_clicks`, primeiro toque por match, pessoa e canal): % de lados de match que tocaram em WhatsApp/Instagram (todos, por grupo, por canal) e o cruzamento com a review (tocou e contactou; tocou e não contactou = barreira, com motivos; não tocou e contactou, separado por quem tomou a iniciativa; nenhum dos dois; de quem tocou, quantos conversaram). Unidade: lado do match; só matches criados depois do início do rastreio e sem pessoas anonimizadas; só toques anteriores à review entram no cruzamento. A % de toques no Instagram conta só os lados em que a outra pessoa tem Instagram. Mostra também "Já se seguem no Instagram?" por grupo. Os CSV trazem a hora do primeiro toque, se foi antes da review e `ig_follow`.

---

## 9. Dados e segurança

### Tabelas (migração SQL em `supabase/migrations/`)

- `participants`: id uuid pk, user_id uuid unique → auth.users, name, email, whatsapp, instagram, city, lang, age smallint (18–99), age_range, time_in_city, origin, interests text[], other_text jsonb, consent_at timestamptz, active bool default true, is_seed bool default false (dados falsos do `scripts/seed.ts`; nunca têm `user_id` nem `email`), created_at
- `matches`: id uuid pk, a_id, b_id → participants, type text check in ('compatible','control'), score numeric, shared_items text[], shared_count int, shared_by_category jsonb, created_at; unique(a_id, b_id), check(a_id < b_id)
- `review_requests`: match_id, participant_id, requested_at, reminded_at; pk(match_id, participant_id)
- `reviews`: id uuid pk, match_id, reviewer_id, os campos da secção 7, created_at; unique(match_id, reviewer_id)
- `email_log`: id, participant_id, kind (`welcome` | `new_match` | `match_nudge` | `review_open` | `review_reminder` | `waitlist`), match_id null, sent_at
- `waitlist_clicks`: participant_id, source (`email` | `button`), created_at; unique(participant_id, source). Lista de espera da pulseira e da app BLOP: o cron envia o convite (`waitlist`) 5 dias depois do cadastro a quem continua no estudo com e-mail (pendentes incluídos); `/me` tem um cartão com o botão; os dois links passam por `/go/waitlist`, que conta o toque e redireciona para `WAITLIST_URL` (sem essa variável não há e-mail nem botão). Bloco 8b do admin mostra convites e toques.
- `participants.pending_review` (bool): perfil novo à espera da verificação (IA do nome e dos textos; se marcar algo ou falhar, espera por um admin) ou pessoa denunciada; não recebe matches novos (`lib/matchingService.ts` e `try_create_match`). Só volta quando não há denúncias abertas nem alertas de perfil por ver (`lib/verification.ts`).
- `reports`: id, match_id, reporter_id, reported_id (on delete set null), reason (`harassment` | `sexual` | `threat` | `spam` | `fake` | `unsafe` | `other`), details ≤ 1000, created_at, resolved_at, resolution (`dismissed` | `banned`); unique(match_id, reporter_id). Feitas em `/me/report/[matchId]` (link no match, na review e nos e-mails de match/review); os admins recebem um e-mail curto.
- `banned_emails`: email (minúsculas), reason, banned_at. O endereço exato banido é recusado no login e no cadastro. Uma variação da mesma caixa de correio (`+etiqueta`, pontos no Gmail; `lib/emailCanonical.ts`) de um e-mail banido, ou de outro perfil ativo, não é recusada: o perfil novo fica pendente com um alerta "E-mail" (`banned_mailbox` / `same_mailbox`, com o nome do outro perfil) para o admin aprovar ou banir.

### RLS
- Um participante lê e atualiza só a própria linha em `participants`.
- Dos seus matches, lê apenas: `name`, `whatsapp`, `instagram`, `age`, `age_range`, `city`, `interests`, `talk_about`, `talk_about_code` e `shared_items` da outra pessoa (nada disto se ela tiver sido anonimizada). Implementar via view ou função `get_my_matches()` com `security definer`, nunca expondo `type` nem `score`.
- Insere a review apenas dos seus próprios matches e apenas depois do prazo (validar também no servidor).
- Admin, cron e matching usam a service role, só no servidor.

### Privacidade (`/privacy`, EN/PT)
Estudo académico do projeto BLOP, do mestrado MIETE. Dados recolhidos: os do perfil, as reviews, os toques nos botões de contacto (não as mensagens) e no link da lista de espera da app BLOP. Quem os vê: os matches veem o primeiro nome, idade, cidade, interesses, aquilo de que a pessoa quer falar, WhatsApp e Instagram (nunca o e-mail); a equipa vê tudo para análise. Os dados são guardados até ao fim do estudo e depois anonimizados ou apagados. "Leave the study" desativa o perfil; "Delete my data" (no fim de `/about`, com confirmação; `lib/deleteParticipant.ts`) elimina os dados e termina a sessão, e também se pode escrever para founders@meetblop.com (anonimização: `name='[deleted]'`, `email`, `whatsapp`, `instagram`, `talk_about` e `talk_about_code` a null, `other_text '{}'`, `active=false`, `deleted_at` preenchido, apagam-se as linhas dessa pessoa em `content_flags`, `contact_clicks` e `waitlist_clicks`; depois apaga-se o utilizador de auth). O primeiro nome e os textos livres (`talk_about`, `other_text`, comentário da review) são verificados por IA (Anthropic, `lib/moderationService.ts`); o nome tem de parecer um primeiro nome real (`not_a_name` para usernames/pseudónimos). Um perfil novo marcado (ou cuja verificação falhou) fica pendente até um admin aprovar; os comentários de reviews só geram alertas. Regras de conduta e responsabilidade na política de privacidade; denúncias guardadas só para a equipa; e-mails banidos guardados durante o estudo. Idade mínima: 18 anos.

---

## 10. Fases de desenvolvimento e critérios de aceitação

**Fase 1 — Base:** scaffold Next.js + Tailwind; clientes Supabase (browser/server/service); migração SQL + RLS; `lib/interests.ts`; i18n com seletor EN/PT; layout base mobile-first.
✓ `npm run build` passa; a migração aplica-se no Supabase sem erros.

**Fase 2 — Login, onboarding e perfil:** `/`, `/login` (Google + magic link), `/join` com validação, `/privacy`, e-mail `welcome`.
✓ Crio conta com Google e com magic link, preencho o perfil e recebo o e-mail.

**Fase 3 — Matching e `/me`:** `lib/matching.ts` + testes; serviço que persiste os matches e envia `new_match`; página `/me`; "Leave the study".
✓ Testes passam; com 2 perfis compatíveis, ambos veem-se em `/me` e recebem o e-mail.

**Fase 4 — Cron e reviews:** `/api/cron` + `vercel.json`; `review_open` e `review_reminder`; formulário condicional com escalas 1–7.
✓ Com `REVIEW_DELAY_DAYS=0`, chamar o cron envia o pedido, a review fica gravada e não se pode repetir.

**Fase 5 — Admin:** `lib/stats.ts` + testes; `/admin` com os 11 blocos; exportação CSV.
✓ Com dados de seed, o placar e os cortes mostram valores coerentes.

**Fase 6 — Seed, deploy e teste:** `scripts/seed.ts` com 100 participantes falsos (mesclando perfis parecidos e opostos; `is_seed = true`, inativos, sem conta nem e-mail, por isso nenhum fluxo automático lhes toca), matching e reviews aleatórias (compatíveis ligeiramente melhores) e toques de contacto; `npm run seed:clean` para limpar o seed (aborta se houver matches entre seed e pessoas reais); guia em `docs/CONFIGURACAO.md`; deploy na Vercel; lista final das variáveis de ambiente e passos de configuração (Google OAuth redirect, SMTP no Supabase e na Vercel).
✓ O link público funciona no telemóvel de ponta a ponta.

## 11. v2: coortes e jogo da password (nov 2026)

- **Coortes** (`participants.cohort`): quem entrou até ao fim da 1.ª fase é `v1` (os 75 do relatório); quem entra depois é `v2` (valor por omissão). Migração `0026_v2_password_game.sql`.
- **v1 não recebe nada**: `sendEmail` (`lib/email.ts`) não envia nenhum e-mail a quem não é `v2`, e o matching (`lib/matchingService.ts`) só usa pessoas `v2` com password. A v1 continua a poder entrar, ver os matches antigos e avaliar (todas as reviews v1 estão abertas: `V1_ENDS_AT` em `lib/site.ts`). A v2 segue o fluxo normal (boas-vindas, matches, nudge, review, lembrete, lista de espera).
- **Password** (`participants.password`): depois do perfil, `/join/password` explica o jogo e pede uma palavra secreta (só letras, 2–20; `lib/password.ts`). Não se altera depois. O exemplo do campo é sorteado de uma lista de palavras pouco comuns (flamingo, pinguim, vulcão…) para não copiarem todos a mesma; a dica pede para evitar palavras banais ("acho", "fixe"). Sem password não há matches; `/me` reencaminha para lá e mostra a password como lembrete. Só o próprio a vê (RLS da própria linha).
- **Objetivo**: dizer a própria password o máximo de vezes nas conversas sem que o match perceba, e descobrir a do match.
- **Mesma língua**: na v2 só há matches entre pessoas com o mesmo idioma (`participants.lang`, o idioma escolhido no site): a pista do número de letras depende da língua e a conversa precisa de uma língua comum (`planMatches`, testado).
- **Pistas**: na página do match aparecem 2 pistas sobre a password do outro: número de letras e tipo de palavra (substantivo, verbo, adjetivo, outro). O tipo é decidido pelo Claude quando a password é gravada (`participants.password_kind`, migração 0029; null se falhar, e aí só aparece o número de letras).
- **Palpites** (`password_guesses`, migração 0028): cada pessoa adivinha a password do match quando quiser, na página do match, com **3 tentativas por match**, e **vê logo se acertou** (repetir a mesma palavra não gasta tentativa; depois de acertar não há mais). Certo = a mesma palavra em qualquer idioma ("heart" = "coração") ou noutra forma (plural, género, gralha); igual ignorando maiúsculas, acentos e pontuação não precisa de IA, o resto é decidido pelo Claude ao gravar o palpite (`lib/guessCheck.ts`) e fica em `is_right` (null se a verificação falhar: aí vale a comparação simples). A password do outro aparece quando a pessoa acerta ou gasta as 3 tentativas. A review já não pede palpite (`reviews.password_guess` deixou de ser usado).
- **Porque pareceu pouco interessante** (todas as reviews, desde 18/11/2026): com interesse 1–3, a review pergunta porquê, com várias respostas possíveis e opcional (idade, género, interesses, perfil pouco detalhado, não estou à procura, outro; `reviews.low_interest_reasons`, migração 0030). Cartão 2c no `/admin` e coluna no CSV.
- **Review**: se contactou, pergunta "Quantas vezes conseguiste dizer a tua password?" (0, 1, 2, 3+; `reviews.password_said`, opcional).
- **Gancho para a review**: os palpites que o outro fez sobre a minha password (e se me apanhou) só aparecem depois de eu avaliar. No primeiro palpite de um match, o outro recebe o e-mail `guess_alert` ("X tentou adivinhar a tua password 👀"), sem dizer se acertou, e o `/me` mostra o aviso no match. Não é enviado a quem já avaliou.
- **Pontos** (`lib/game.ts`, testado): +5 / +3 / +1 por password descoberta à 1.ª / 2.ª / 3.ª tentativa (logo), +1 por cada vez que disse a sua (até 3 por match), +1 por match em que diz que mandou a primeira mensagem (ambos podem dizê-lo), +1 por review. Nada premeia esconder a palavra (os +2 por "sobreviver" foram retirados: incentivavam a não dar pistas).
- **Conquistas**: primeiro palpite, olho de lince (3 passwords descobertas), mestre da lábia (disse a password 5 vezes), quebra-gelo (mandou a primeira mensagem), detetive completo (avaliou todos os matches com avaliação aberta). No `/me`, com as que faltam a cinzento.
- **Ranking** (`/me/leaderboard`): top 10 e a posição da pessoa; empates partilham o lugar. Só pessoas ativas com password e pontos. Cada pessoa aparece com uma alcunha aleatória ("Flamingo Violeta", `participants.nickname`) ou com o primeiro nome, se o escolher no ecrã da password (`leaderboard_show_name`, alterável no `/me`). **Prémio: entrada grátis na festa BLOP para os 3 primeiros lugares** no fim do estudo.
- **Admin**: filtro de versão (V2 por omissão, V1, Consolidado), guardado num cookie e válido em todas as abas e no CSV; cartão "Jogo da password" (com password, quantas vezes a disseram, palpites, quem descobriu por grupo, review entre quem tentou vs não tentou, ranking com nomes reais e o pódio do prémio); a aba Participantes mostra a versão, a password e os palpites; o CSV inclui `cohort`, `password`, `nickname`, `leaderboard_show_name`, os palpites de cada review (`password_guesses`, `password_guess_right`) e um CSV próprio de palpites.
- **Eliminação de dados** apaga também a password.

## 12. Avaliação da experiência e passagem da v1 para a v2 (18/11/2026)

**Avaliação da experiência, separada da review de cada match.** A review de cada match deixou de perguntar sobre a ideia (gostas da ideia, para que serve, personalidade, festa): fica mais curta. Essas perguntas passam para a avaliação da experiência BLOP (`experience_reviews`, uma linha por pessoa, migração 0031), feita **uma vez**, logo depois da primeira review de um match (`/me/experience`); se a pessoa carregar em "Mais tarde", fica um cartão no `/me` até responder. Na v2 pergunta também "Quão divertido foi o jogo da password?" (1–7, opcional) e tem um comentário livre (verificado por IA como os outros). No `/admin`, as respostas são copiadas para as reviews dessa pessoa, para as estatísticas que já existiam (gosta da ideia, para que serve, festa, personalidade) continuarem a funcionar; há um CSV próprio ("experiencia") e a média do jogo no cartão 2b.

**Passagem da v1 para a v2.**
- Quem é da v1 e continua no estudo, ao entrar, vê primeiro `/me/whats-new` (novidades: matching melhor, jogo da password, ranking com prémio, avaliações mais curtas; os matches antigos continuam visíveis mas não contam para o jogo). Pode escolher "Agora não" e ver os matches antigos (`/me?old=1`, com um aviso no topo).
- "Rever o meu perfil e entrar" abre `/me/update`: o formulário de inscrição preenchido com o perfil atual (sem o consentimento, já dado). Ao guardar, os textos voltam a ser verificados por IA (só alertas no `/admin`) e segue para `/join/password`.
- Ao gravar a password, a pessoa passa a `cohort = 'v2'` (`upgraded_at`): volta a receber e-mails e matches, só com pessoas da v2.
- **Os matches da v1 não contam na v2**: não ocupam vagas (a pessoa começa do zero, mas nunca volta a ter match com quem já teve), não geram e-mails de review, não entram no jogo nem no ranking.
- **Análise**: no filtro de versão, cada match pertence à versão da sua data (antes ou depois de `V1_ENDS_AT`) e as suas reviews e cliques seguem-no; pessoas da v1 = entraram antes da v2; pessoas da v2 = `cohort = 'v2'` (quem passou aparece nas duas).
- **E-mail de convite** (`v2_invite`, EN/PT): só sai pelo botão do `/admin` (secção 8d, com teste aos admins e confirmação), uma vez por pessoa, para quem é da v1, está ativo, não foi apagado nem está em verificação. É o único e-mail que a v1 ainda pode receber.


**Review aberta logo (18/11/2026).** A review de um match pode ser feita assim que o match existe (`reviewOpensAt` = data do match). O ecrã da review pede primeiro para falar com a pessoa e, na v2, lembra que quem falhou a password pode voltar a conversar para a descobrir (sem nunca a perguntar diretamente) e tentar outra vez na página do match. Os e-mails e lembretes não mudam: continuam a sair `REVIEW_DELAY_DAYS` depois do match, e é a partir dessa data (`reviewDueAt`) que a app empurra para avaliar (cartão no `/me`, contador na tab de avaliações, conquista "Detetive completo", botão "Abrir avaliação agora" no admin).

**Língua de conversa (18/11/2026).** O perfil pergunta "Em que língua queres conversar com os teus matches?" (Português / English; vem marcada com a língua do site; `participants.match_lang`, migração 0032, preenchida com `lang` para quem já existia). O matching junta pessoas pela `match_lang`; a `lang` continua a ser a língua do site e dos e-mails e muda com o botão EN/PT, sem mexer nos matches.

**Convidar um amigo (24/11/2026).** Cada participante da v2 (ativo, com password) tem no `/me` um cartão "Convida um amigo" (com atalho no perfil): o link pessoal `match.meetblop.com/i/<código>` (código de 6 letras sem caracteres ambíguos, `participants.invite_code`, migração 0033), botão para partilhar no WhatsApp com a mensagem pronta e botão para copiar. Abrir o link guarda o código num cookie (30 dias); ao criar o perfil, a pessoa fica com `invited_by` = quem a convidou (nunca ela própria). **+4 pontos no ranking por cada amigo convidado que entra no jogo (escolhe a password), até 5 amigos (máx. 20 pontos)**; conquista "Embaixador" a partir de 3. Quem convidou e quem foi convidado **nunca fazem match entre si** (já se conhecem). No admin: coluna "Convites" no ranking, "Convidado por" nos Participantes e `invited_by`/`invite_code` no CSV, para separar na análise quem entrou por convite (não é amostra aleatória). Apagar os dados anula o código de convite.


**Correção (24/11/2026): vagas na base de dados.** A função `try_create_match` contava todos os matches para as vagas, incluindo os da v1; quem passou da v1 para a v2 tinha as vagas cheias e todos os matches novos eram recusados. Agora conta só os matches criados desde `V1_ENDS_AT` (migração 0034, parâmetro `p_counted_since`), como o resto do matching. O cron passou também a preencher o tipo de palavra das passwords gravadas quando a IA estava em baixo (`lib/passwordHints.ts`).

**Contas fantasma e contas de teste (24/11/2026).** `participants.is_ghost` (migração 0035): a conta vê a app como qualquer participante, mas nunca entra no matching, não aparece no ranking e só conta no admin em "Tudo". Liga-se/desliga-se em /admin → Participantes. As contas de teste e2e (`blopmatch+e2e01…10`) só fazem match entre si, nunca com pessoas reais (`group` no matching).

**E-mails avulsos para uma lista (28/11/2026).** Secção 8e do `/admin`: escolhe-se uma campanha (HTML pronto, p. ex. o convite da festa de 4/12 exportado do Stripo: original em `design/campaigns/`, versão usada em `emails/campaigns/*.ts`, registada em `lib/campaigns.ts`), cola-se uma lista de endereços e envia-se um e-mail por pessoa. `campaign_sends` (migração 0036) guarda campanha + caixa de correio canónica antes de enviar, para ninguém receber a mesma campanha duas vezes; banidos são saltados; as respostas vão para founders@meetblop.com. Há "Enviar teste aos admins" e um link para ver o e-mail.

**Entregabilidade (30/11/2026).** Os e-mails saem de `blopmatch@gmail.com` pelo SMTP do Gmail (SPF/DKIM/DMARC do gmail.com, que passam sozinhos). Para reduzir o spam: todos os e-mails levam versão em texto simples (`htmlToText`) e o cabeçalho `List-Unsubscribe` (mailto para founders@meetblop.com). Na secção 8e do admin, o teste pode ir para qualquer endereço (p. ex. o do mail-tester.com, que dá uma nota de risco de spam). Próximo passo, se o spam continuar: enviar com o domínio próprio (p. ex. `match@meetblop.com`) por um serviço de envio, com SPF/DKIM no DNS. Estado do DNS de meetblop.com (Zoho): SPF `include:zohomail.eu`, DKIM `zmail`, DMARC `p=none`.

**Grupo de WhatsApp dos participantes (03/12/2026).** A avaliação da experiência pergunta "Queres entrar num grupo de WhatsApp só para participantes do BLOP Match, para conversar e combinar encontros?" (Sim/Talvez/Não; `experience_reviews.whatsapp_group`, migração 0037), com o aviso de que os membros veem os números uns dos outros. Por agora, a equipa adiciona as pessoas à mão: lista com nome e WhatsApp de quem disse Sim ou Talvez na secção 8f do admin (e coluna no CSV da experiência). Aviso de privacidade atualizado.
