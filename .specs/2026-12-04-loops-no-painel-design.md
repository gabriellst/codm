# Loops ativos no painel da nuvem (N9) — contrato

**Data:** 2026-12-04 · **Pedido do dono:** "os loops tem que aparecer se estão ativos na tela" (30/11), design N9 aprovado ("Está bom dessa forma"), cobrado em 04/12: "já subiu a versão que deixa os loops em cima na dashboard cloud?".

## O que aparece (N9)

Uma faixa entre o cabeçalho do quadro e o kanban: título `Loops ativos (n)` + `· k pausado(s)` quando houver; um cartão por loop com o título, a pílula **Ativo** / **Pausado**, a cadência e a próxima execução (`Todo dia às 13:00 · próximo hoje 13:00`, `Seg, qua às 09:00 · próximo seg 09:00`, `A cada 2 h · próximo 15:20`), e a última execução (`Última: ontem 13:00`). Pausado: `Pausado — retome no app ou peça no grupo`. Sem loops, a faixa não aparece. Ativos primeiro, depois por próxima execução.

Não existe na linha 0.13 quem pausou nem o resultado da última execução — não aparecem (o N9 os mostrava; ficam fora).

## Contrato (congelado)

Arquivo compartilhado `packages/api/typescript/src/shared/schemas/PanelLoopSchema.ts` — **idêntico** na main e na linha 0.13:

```ts
export const PANEL_LOOPS_MAX = 50
export const PanelLoopScheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal(LoopScheduleKind.DAILY),
    timeOfDay: z.string().regex(/^\d{2}:\d{2}$/),
    weekdays: z.array(z.enum(DayOfWeek)).min(1).max(7),
    timezone: z.string().min(1).max(64),
  }),
  z.object({ kind: z.literal(LoopScheduleKind.INTERVAL), everyMinutes: z.number().int().min(1).max(10080) }),
])
export const PanelLoopSchema = z.object({
  loopId: z.uuid(),
  /** A primeira linha não vazia do prompt, cortada em 80 (com "…"). O prompt inteiro nunca vai à nuvem. */
  title: z.string().trim().min(1).max(80),
  schedule: PanelLoopScheduleSchema,
  enabled: z.boolean(),
  nextRunAt: z.iso.datetime().optional(),
  lastFiredAt: z.iso.datetime().optional(),
})
```

- **Ida (daemon → nuvem):** no `PUT /panel/roster` (o pull de 15 s), cada grupo ganha `loops: PanelLoop[]` **opcional** (máx. 50). Ausente = o daemon não informa (rosters antigos) → a nuvem **mantém** o que tinha; presente (inclusive `[]`) → substitui.
- **Guarda:** `panel.panel_groups.loops jsonb NOT NULL DEFAULT '[]'` (migração pg **0011**, só acréscimo). Parseado no read com `PanelLoopSchema` (linha inválida é descartada, nunca derruba o quadro).
- **Volta (nuvem → tela):** `GET /panel/g/:token/board` ganha `loops: PanelLoop[]` (sempre presente; `[]` quando nenhum).
- Só acréscimos: um roster sem `loops` continua válido; um daemon 0.13.7 contra a nuvem antiga tem `loops` descartado pelo Zod (não quebra o pull).

## Entregas

1. **Nuvem (main):** schema compartilhado, `SyncPanelRoster` aceita e guarda, migração pg 0011, `GetPanelBoard` devolve, SDK, faixa N9 no `PanelBoard` (larga e celular), i18n pt/en, testes + stories.
2. **Desktop 0.13.7:** o mesmo `PanelLoopSchema`; `PublishPanelRoster` manda os loops do grupo (título da primeira linha do prompt); tipos da SDK da nuvem acrescidos à mão (como `personId`).
3. **Ordem:** migração 0011 em produção → merge/deploy da nuvem → 0.13.7.
