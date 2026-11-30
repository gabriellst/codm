# Painel unificado por pessoa — design

**Data:** 2026-11-30 · **Pedido do dono:** "se eu estiver logado em carlos, consigo ver num select no canto superior direito todos os [grupos] que estão logados em carlos".
**Decisões do dono (30/11):** (1) "logado em Carlos" = a pessoa identificada no painel (o Carlos do grupo), não a conta Claude; (2) aceita que a nuvem passe a ligar a mesma pessoa entre os grupos.

## Problema

Hoje a identidade do painel é **por grupo**, por desenho de privacidade:

- `memberId = HMAC(chave-da-máquina, threadId + "\n" + externalId)` (`thread/services/PanelMemberKey`) — o mesmo Carlos tem um id diferente em cada grupo; a nuvem não consegue ligá-los.
- A sessão (`panel.panel_sessions`) vale para UM `threadId`, e o cookie vai com `Path=/panel/g/<token>`.

Quem participa de vários grupos precisa abrir cada link e se identificar (código no WhatsApp) em cada um.

## Decisão

### 1. Id de pessoa (daemon)

`personId = HMAC-SHA256(chave-da-máquina, "person\n" + externalId)`, 128 bits base64url — a MESMA chave do `memberId`, com separação de domínio (`"person\n"`) para nunca colidir com um `memberId`. Opaco: sem telefone, irreversível sem a chave que nunca sai da máquina. Mesmo valor para a pessoa em todos os grupos **daquele dono** (a chave é da instalação).

O `PublishPanelRoster` manda `personId` junto de cada membro. Limite conhecido: um membro endereçado por `@lid` num grupo e por telefone em outro não é ligado (medido na VPS em 30/11: os 8 grupos com tarefas só têm JIDs de telefone — 18 pessoas, 15 em mais de um grupo). Quem não for ligado continua podendo se identificar naquele grupo como hoje.

### 2. Contrato (nuvem)

- `PanelRosterMemberSchema = PanelMemberSchema.extend({ personId })` — **só** na entrada do roster (`SyncPanelRosterInputSchema`). `personId` é **opcional**: daemons antigos não mandam, e tudo continua exatamente como hoje.
- `personId` **nunca** sai para o navegador: `PanelMemberSchema` (saídas de verify, `/me`, lista de membros) continua sem ele, e quem devolve membros mapeia explicitamente (não confiar no strip do Zod).
- Guardado no jsonb `panel_groups.members` (o tipo `PanelMember` ganha `personId?`). Sem migração para isso.

### 3. Sessão de pessoa (nuvem)

- `panel.panel_sessions` ganha `person_id text NULL` (migração Postgres). O verify grava o `personId` do membro (quando houver).
- **Cookie novo** `codm_panel_person`, `Path=/panel`, HttpOnly, Secure, SameSite=Strict, 30 dias — nome distinto do cookie por grupo (dois cookies de mesmo nome em paths diferentes deixam o vencedor a cargo do parser).
- **Regra única em `resolvePanelDevice`** (identity, ações, lista de grupos): a sessão identifica o visitante num grupo G se, sem expirar,
  - `session.threadId === G.threadId` e o `memberId` está no roster ATUAL de G (regra de hoje); **ou**
  - `session.personId` existe, `session.ownerId === G.ownerId`, e algum membro do roster ATUAL de G tem esse `personId`.

  Devolve sempre o **membro de G** (o `memberId` de G) — o daemon resolve ações por `threadId\nmemberId` de G.
- O controller lê os dois cookies: primeiro o de pessoa, depois o legado do grupo.
- **Migração das sessões existentes** (30 dias, por grupo): no `GET /me`, quem foi identificado pelo cookie legado e cujo membro tem `personId` tem a sessão promovida — a linha ganha `person_id`, a resposta seta o cookie de pessoa com o MESMO token e apaga o legado. Assim o Carlos já identificado vê o seletor sem pedir código de novo.
- **Sair** apaga a linha da sessão e limpa os dois cookies — sai de todos os grupos de uma vez.
- **Girar o link** de um grupo T (`revokeGroup(T)`) mata as sessões ABERTAS em T, inclusive uma sessão de pessoa aberta ali (que deixa de valer em todos os grupos). Mantido como hoje: girar é reset de segurança.

### 4. Lista de grupos da pessoa (nuvem)

`GET /panel/g/:token/groups` (público, como os outros do painel):

- Visitante não identificado → `{ groups: [] }`.
- Identificado sem `personId` (daemon antigo) → só o grupo atual.
- Identificado com `personId` P → os grupos do MESMO dono cujo roster atual tem P (leitura pelo índice de dono, filtro em memória — o jsonb `members` não é consultado por dentro), o atual incluído.
- Cada item: `{ token, name, current }`, ordenado por nome. `Cache-Control: no-store` (a resposta entrega links de outros grupos — só a quem é membro deles agora).

### 5. Tela

`GroupSwitcher` no cabeçalho do **quadro**, ao lado do `IdentityChip` (canto superior direito); escondido com menos de dois grupos. Escolher outro grupo = navegação simples para `/panel/g/<token>` (o token é lido do endereço uma vez). Não volta na tela da tarefa (PR #86 tirou a identidade de lá).

## Entregas

- **Nuvem + daemon da main** (branch `feat/painel-por-pessoa`, PR para main): contrato, migração, store, `resolvePanelDevice`, verify/me/forget, `ListPanelGroups`, SDK, `GroupSwitcher`, e o daemon da main mandando `personId` (paridade).
- **Desktop 0.13.5** (linha 0.13, depois da 0.13.4): `PanelMemberKey.personIdOf` + `PublishPanelRoster` + tipos da SDK da nuvem + bump.
- **Ordem**: nuvem primeiro (aceita e guarda `personId`), depois 0.13.5.

## Testes que o caminho feliz não cobre

- Sessão do dono A nunca identifica num grupo do dono B, mesmo com o mesmo `personId`.
- Pessoa removida do roster do grupo alvo não é identificada nem listada lá.
- Roster sem `personId` (daemon antigo) → comportamento idêntico ao de hoje; lista só o grupo atual.
- Ação pedida no grupo B com sessão aberta em A chega ao daemon com o `memberId` de B.
- Promoção da sessão legada no `/me`; Sair limpa os dois cookies e apaga a sessão.
- Girar o link de T derruba a sessão de pessoa aberta em T.
- `personId` não aparece em nenhuma resposta pública (`/me`, verify, membros, grupos).
