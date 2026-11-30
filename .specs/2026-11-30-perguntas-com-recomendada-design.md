# Perguntas com alternativas, recomendada e "Outro" — contrato e protótipo

**Data:** 2026-11-30 · **Decisão do dono:** opção B, validada no protótipo **N11** (`design/codm.pen`, branch `design/painel-pendencias-loops`, commit db908bcc): perguntas com alternativas, a recomendada (⭐) e sempre um campo "Outro" (resposta livre). "Ótimo assim, prossiga até fazer tudo."

## Regras (do dono, 25/11 + 30/11)

1. Uma tarefa pode ter várias perguntas abertas; elas são **numeradas** (1, 2, …) — o número só aparece quando a tarefa tem mais de uma aberta.
2. Cada pergunta tem **alternativas A, B, C…** (2 a 6), uma por linha, com **linha em branco entre elas** no WhatsApp.
3. **Recomendada (⭐)** é opcional:
   - com recomendada → se ninguém responder no prazo, a tarefa **segue com a recomendada** e avisa no grupo;
   - sem recomendada → a tarefa fica **🔒 bloqueada** até alguém responder, com **lembrete no grupo** a cada 4 h.
4. **"Outro" sempre existe**: qualquer pergunta aceita resposta livre além das alternativas.
5. Responder: no painel, clique na alternativa ou escreva em "Outro"; no grupo, **citando a mensagem da pergunta** com `A`, `1A` ou um texto. Sem citar, `1A` / `1: texto` só vale quando **uma única tarefa** da conversa tem perguntas abertas — senão é conversa normal.
6. Qualquer pessoa que pode falar com o agente responde (o dono pediu "quem responder destrava") — `releaseRequired` é sempre `false` nesta linha.

## Contrato (congelado — reaproveita a main, só acréscimos)

Fonte: `shared/objects/StopAsk.ts`, `shared/schemas/AskViewSchema.ts`, `shared/schemas/PanelActionSchema.ts` da main; enums `StopKind`, `StopResolution`, `PanelActionKind`, `AskAnswerKind` da main.

### Pergunta (o que o agente declara — ferramenta `AskOperator` ampliada)

`StopAsk` da main, sem `effects`/`addresseeId`/`onPublished` em uso nesta linha:

```ts
StopAsk = {
  question: string(1..1000)
  options:  { id: 'A'|'B'|…, label: string(1..200) }[]   // 0..6 (0 = só "Outro")
  default?: { kind: 'OPTION', optionId } | { kind: 'TEXT', text }   // ⭐ a recomendada
  effects: []                                                       // sempre vazio aqui
}
```

- **Com `default`** → stop `QUESTION_ASKED`, `due_at` = entregue no grupo + prazo (padrão **2 h**; o agente pode pedir outro, 15 min..48 h). No prazo: resolução `DEFAULT_APPLIED`, aviso no grupo, a tarefa segue com a recomendada.
- **Sem `default`** → stop `DECISION_REQUESTED`, sem prazo; 🔒 bloqueada; lembrete no grupo a cada 4 h enquanto aberta.
- Corpo da ferramenta (o que o modelo preenche): `{ question, options?: string[] (2..6 rótulos, ids A.. na ordem), recommended?: 'A'|'B'|…, deadlineMinutes?: 15..2880 }`. Sem `options` = a pergunta de hoje (só texto livre).

### Resposta (painel, grupo e console — uma só)

`AskAnswer = { kind: 'OPTION', optionId } | { kind: 'TEXT', text(1..2000) }` — o da main, **sem mudança**. TEXT ("Outro") é sempre admissível (`admitsAnswer`), no daemon e na nuvem (`RequestPanelAction.offers`).

### Pergunta como o painel vê (`AskView`) — só acréscimos

- `number?: int ≥ 1` nos dois membros — a numeração da pergunta dentro da tarefa (`issue_stops.seq`).
- `defaultOptionId?: string` no membro `QUESTION_ASKED` — qual alternativa tem a ⭐ (o `defaultLabel` continua).
- `releaseRequired: false` sempre vindo desta linha.

Compatível nas duas ordens de deploy: campos opcionais; a nuvem não recusa um roster antigo nem um novo.

### Banco

As migrações SQLite **0036–0038 da main são portadas byte a byte** (mesmo nome, mesmo SQL, snapshots e journal; cópia `//go:embed` do gateway). O ledger casa por **nome**: na VPS (que rodou a 0.12) elas já estão aplicadas e são no-op; num banco novo ou parado na 0035 são aplicadas. Colunas usadas: `issue_stops.ask`, `answer`, `answered_by`, `seq`, `due_at`, `ask_entry_id`. As tabelas que elas criam e esta linha não usa (lotes, atributos) ficam declaradas no Drizzle e paradas.

## Formato no grupo (literal — o teste compara)

Uma pergunta:

```
❓ video-na-landing-19 precisa de uma resposta

A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?

A) Publicar agora ⭐

B) Esperar o fim do dia

Sem resposta em 2 h, sigo com A.

Responda citando esta mensagem: A, B — ou escreva outra resposta.
```

Bloqueada (sem recomendada): sem `⭐`, a linha do prazo vira `🔒 Parada até alguém responder.` Duas ou mais abertas na mesma tarefa: cada uma vem como `1.` / `2.` na frente da pergunta e a instrução vira `1A, 2B`.

## Fora do escopo

`AskEffect`/quem-pode-liberar, lotes, supervisor, política de saída — partes do ciclo de vida abandonado em 25/11.
