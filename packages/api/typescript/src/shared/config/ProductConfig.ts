import { z } from 'zod'

/**
 * Product env seam — the product-specific analog of the kernel `Config`
 * (`@codm/core-typescript` → `core/src/utils/Config.ts`), mirroring the origin fork's decision to keep
 * the product Config in `src/shared` (origin-fork@f04e8a0f `packages/api/src/shared/utils/Config.ts`).
 *
 * The kernel Config holds ONLY generic, product-agnostic env (DB/Redis/OTEL/PORT, generic secrets,
 * GO_* worker topology, credential-vault key). Everything whose existence is dictated by THIS
 * product's third-party integrations — payment-provider / marketing / store-integration OAuth
 * credentials — lives here so a fresh product can drop this seam and author its own without
 * touching the kernel. Rule of thumb: would a brand-new product still need this var? Yes → kernel;
 * no → here.
 *
 * Same shape as the kernel Config: a raw field-level Zod schema parsed once against `process.env`,
 * surfaced as `ProductConfig.env.X`. Defaults/coercion reproduce exactly what these vars had while
 * they lived in the kernel Config, so `ProductConfig.env` keeps identical types for identical
 * inputs. No cross-field derived defaults and no production secrets guard exist for these today
 * (they were plain `.optional()` / `.default('')` in the kernel), so there is no `.transform()` /
 * `.superRefine()` — add one here (not in the kernel) if a product integration later needs it.
 *
 * ref: origin-fork@f04e8a0f (product Config in src/shared); relocated from the kernel Config by W0-3.
 */
export const ProductEnvSchema = z.object({
	// Product display name — the brand string rendered in transactional-email chrome
	// (MailSender `Layout`: header title + footer copyright). Neutral default so a fresh product
	// renders without a brand until it sets this; the port carries NO hard-coded brand.
	PRODUCT_NAME: z.string().default('Your Product'),

	// Backstop do watchdog de inatividade do `ClaudeAgentRunner` (§4.3 regra 5) — nenhum frame por
	// este tempo significa que o run travou. `z.coerce` espelha o `Number(<env> ?? default)` anterior
	// para um valor setado; um override impossível de parsear falha ALTO no boot em vez de virar
	// `NaN` em silêncio.
	//
	// Veio do kernel na F3/T1: o `ClaudeAgentRunner` é do contexto `agent`, e o core não tem por que
	// conhecer o orçamento de inatividade de um runtime de agente que só este produto tem. Um core
	// portável não carrega botão de produto.
	CODM_AGENT_INACTIVITY_MS: z.coerce.number().default(180_000),

	// A partir de quantos tokens de contexto o `claude` compacta a sessão sozinho — vira
	// `CLAUDE_CODE_AUTO_COMPACT_WINDOW` no ambiente de cada spawn do `ClaudeAgentRunner`.
	//
	// Sem isso, um modelo de janela de 1M só compacta perto de 965k, e cada chamada de uma issue longa
	// relê esse contexto inteiro: medido em 04/11, 73% do custo de 30 dias veio de chamadas acima de 300k.
	// 300k foi o ponto escolhido na simulação (−53% nas issues), contra 200k (−56% com 56% mais
	// compactações). A faixa é a que o CLI aceita; fora dela ele mesmo trocaria o valor por um limite.
	CODM_AGENT_AUTO_COMPACT_WINDOW: z.coerce.number().int().min(100_000).max(1_000_000).default(300_000),

	// O TETO DA PAUSA POR LIMITE DE USO — por quanto tempo, no máximo, a fila do agente espera antes de
	// perguntar de novo ao provedor, mesmo quando o reset informado pelo CLI está a dias de distância.
	//
	// O limite é da CONTA, e a conta muda debaixo da pausa: medido em 05/11, o CLI foi logado numa conta
	// nova e zerada, outras issues rodavam nela, e quatro itens seguiam pausados até 10/11 14:00 pelo
	// limite semanal da conta antiga. Perguntar de novo é barato: a recusa volta na hora, não gasta
	// tokens e não gasta tentativa (`MailboxRepository.defer` a devolve). Abaixo do piso de 60 s do
	// despachante (`PROVIDER_PAUSE_FLOOR_MS`) quem vale é o piso — ele existe para que um valor pequeno
	// não vire um laço de reivindica-recusa-reivindica.
	CODM_AGENT_LIMIT_RECHECK_MS: z.coerce
		.number()
		.int()
		.positive()
		.default(30 * 60 * 1000),

	// O ORÇAMENTO DE COTA SEGURA DE FATO? (fase 4, item 2 — decisão do dono de 19/11: observar uma semana antes.)
	//
	// `false` (padrão) = OBSERVAÇÃO: o despachante calcula a admissão, grava `agent.quota.held { enforced: false }`
	// na transição e mostra na saúde — e não segura nada nem anuncia nada (sem `BUDGET_HELD`, sem `WAITING_BUDGET`).
	// `true` = a pista de tarefas fecha quando o orçamento nega. `z.stringbool()` e não `z.coerce.boolean()`: este
	// último leria a string "false" como verdadeiro e ligaria o orçamento em silêncio.
	CODM_AGENT_QUOTA_ENFORCE: z.stringbool().default(false),

	// O QUE O SUPERVISOR FAZ COM OS VEREDITOS (fase 5, item 3). Todo veredito fica registrado em
	// `agent.supervisor.reviewed` (auditoria). Cru aqui de propósito: o conjunto fechado é o enum `SupervisorMode`
	// do `agent` (`shared` não consome contexto nenhum), que o lê com `z.enum(SupervisorMode)` e o padrão
	// (`SUPERVISOR_MODE_DEFAULT` = `ACT`, decisão do dono de 20/11) — um valor fora do enum falha ALTO no primeiro uso,
	// nunca vira outro modo.
	CODM_AGENT_SUPERVISOR_MODE: z.string().trim().optional(),

	// O MÁXIMO DE TURNOS DE TAREFA SIMULTÂNEOS (fase 4, item 1). A vaga efetiva é o mínimo deste, do portão de
	// disco da máquina e da admissão do orçamento. Voltar a 4 é configuração, não build.
	CODM_AGENT_ISSUE_SLOTS_MAX: z.coerce.number().int().min(1).max(6).default(6),

	// O NOME DO ARQUIVO DE STORE dentro do `CODM_DATA_DIR` (F3/T8).
	//
	// Estava literalizado em 10 lugares, dois deles em LINGUAGENS DIFERENTES que precisam casar byte
	// a byte — `FileLibsqlDriver` aqui e `core/db/sqlite/store.go` do outro lado, cujos comentários
	// admitiam ser espelhos um do outro. Num rebrand pela metade o TS abria um banco e o Go abria
	// outro, sobre o mesmo diretório, sem erro nenhum.
	//
	// O default fica AQUI e no gêmeo Go, e os dois são pinados pelo rail `db-file-name.test.ts`. O
	// literal em si é legítimo: este é o arquivo de configuração DO PRODUTO, e o nome do banco do
	// produto é o produto se nomeando. O que não era legítimo era ele aparecer em mais nove lugares.
	CODM_DB_FILE_NAME: z.string().min(1).default('codm.db'),

	// A TAG DE MENÇÃO de último recurso (F3/T8). O `MentionGate` a cunhava com um literal, e ela é o
	// que o operador DIGITA para invocar o agente — num fork, a marca errada aqui significa um agente
	// que não responde ao próprio nome. O literal fica neste arquivo, que é a config DO PRODUTO, e não
	// mais espalhado por uma regra de domínio.
	CODM_MENTION_FALLBACK_TAG: z.string().trim().min(1).default('codm'),

	// O PAINEL REACT DA NUVEM (spec 2026-11-24 §6): `required` na imagem da nuvem (o build exige o bundle),
	// `optional` em dev — a casca responde 503 com a instrução de buildar o painel em vez de uma página vazia.
	CODM_PANEL_WEB: z.enum(['required', 'optional']).default('optional'),

	// DE ONDE O PAINEL DA NUVEM PODE CARREGAR MÍDIA DOS ARTEFATOS (spec 2026-11-30 §6/§7): as origens que entram no
	// `img-src` e no `media-src` da CSP da casca (`panel/controllers/PanelPage.ts`). O padrão é o Cloudflare Quick
	// Tunnel, cujo subdomínio muda a cada restart do cloudflared; um subdomínio fixo depois é só trocar esta lista.
	// Separadas por vírgula, como `CORS_ALLOWED_ORIGINS`. Cada uma é validada aqui porque vai parar num cabeçalho de
	// resposta: só `http(s)://host[:porta]`, com um `*.` opcional à esquerda — nunca caminho, aspas, espaço ou `;`
	// (que abriria outra diretiva). Um valor fora disso falha ALTO no boot. Vazia = só `'self'`.
	CODM_PANEL_ARTIFACT_ORIGINS: z
		.string()
		.default('https://*.trycloudflare.com')
		.transform(value =>
			value
				.split(',')
				.map(origin => origin.trim())
				.filter(origin => origin.length > 0),
		)
		.pipe(z.array(z.string().regex(/^https?:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/i))),
})

/** Structural parity export — compared against REPO.env (owners: ts-product | billing-gateway). */
export const PRODUCT_ENV_KEYS = Object.keys(ProductEnvSchema.shape)

export const ProductConfig = {
	env: ProductEnvSchema.parse(process.env),
} as const
