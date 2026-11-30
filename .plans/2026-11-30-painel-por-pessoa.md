# Painel unificado por pessoa — plano (nuvem + daemon da main)

Spec: `.specs/2026-11-30-painel-por-pessoa-design.md`. Branch `feat/painel-por-pessoa`, a partir de `origin/main`.

## Fatias (em ordem; cada uma é um commit)

1. **Contrato + migração** — `PanelMember.personId?` (jsonb, sem migração); `panel_sessions.person_id text NULL`
   (migração pg gerada pelo drizzle-kit: SQL + snapshot + journal, como a 0009); `PanelRosterMemberSchema`
   só na entrada do roster.
   Gate: `bun x tsc -p tsconfig.build.json --noEmit` (api-ts).
2. **Store + regra + cookies** — `PanelSessionRow.personId`, `attachPerson` (condicional: só onde `person_id`
   é nulo), `groupsOfOwner`; `resolvePanelDevice` com a regra única do §3 (casador puro sessão×grupo, cookie de
   pessoa primeiro, cai para o legado quando não identifica) devolvendo `via`; cookie `codm_panel_person`
   (`Path=/panel`); verify grava `personId` e seta o cookie de pessoa SÓ quando o membro tem `personId`
   (sem ele, o cookie por grupo de hoje — daemon antigo idêntico a hoje); `/me` promove a sessão legada;
   Sair apaga a sessão e limpa os dois cookies; ações leem os dois cookies. Vários `Set-Cookie` pelo
   `rawResponse` (precedente: `SignInSocial`). Membros saem por um mapeador explícito (`personId` nunca sai).
   Gate: `bun test src/panel`.
3. **Lista de grupos** — `ListPanelGroups` + `GET /panel/g/:token/groups` (público, `no-store`), §4.
   Gate: testes 1–8 da spec em `PanelIdentity.test.ts` / `PanelAction.test.ts` / `PanelIdentityCookie.test.ts`.
4. **Paridade do daemon da main** — `PanelMemberKey.personIdOf`, `PanelRosterMember.personId`,
   `PublishPanelRoster` manda `personId`. Gate: `bun test src/thread/usecases/PublishPanelRoster.test.ts`.
5. **SDK** — `bun sdk`; `listPanelGroups` presente; `personId` só no tipo de entrada do roster.
6. **Tela** — `GroupSwitcher` no cabeçalho do quadro (ao lado do `IdentityChip`), escondido com < 2 grupos,
   consulta habilitada só com membro identificado (depois da promoção do `/me`); invalida a lista no
   identificar/Sair; i18n pt/en; story + caso no `PanelApp.test.tsx`. Nada na tela da tarefa.
   Gate: `bun x tsc --noEmit` + `bun test src/panel` (app-react).

## Fechamento

- `cd packages/api/typescript && bun x tsc -p tsconfig.build.json --noEmit`
- `cd packages/api/typescript && bun test src/panel src/thread/usecases/PublishPanelRoster.test.ts`
- `cd packages/app/react && bun x tsc --noEmit && bun test src/panel`
- biome nos arquivos tocados
- Deploy: `drizzle:migrate:cloud` ANTES do código novo (o boot recusa schema atrasado); nuvem antes do 0.13.5.
