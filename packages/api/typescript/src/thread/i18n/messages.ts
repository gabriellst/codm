import { AskAnswerKind, Language, StopKind } from '@codm/contracts-typescript/wire/enums'
import { defineMessages } from '@shared/i18n/messages'
import type { AskDefault } from '@shared/objects'
import { PanelActionEcho } from '../enums/PanelActionEcho'

/**
 * O vocabulário que o contexto `thread` diz NO CANAL — a superfície que o frontend nunca traduz,
 * porque quem renderiza é o WhatsApp e nenhum `t()` roda ali.
 *
 * Tudo que o APP renderiza continua no padrão da casa: o backend emite código/estrutura e
 * `packages/app/react/src/locales/*` traduz. Este catálogo é a exceção nomeada, não uma segunda via.
 *
 * O mecanismo vive em `@shared/i18n` e não tem vocabulário de domínio; o conteúdo vive aqui, com o
 * contexto que o emite.
 */

const STOP_TITLES_PT: Record<StopKind, string> = {
	[StopKind.SERVER_ERROR]: 'Erro do provedor — o agente esbarrou num limite ou numa indisponibilidade',
	[StopKind.BLOCKED_BY_CLASSIFICATION]: 'Resposta barrada pela classificação',
	[StopKind.HUMAN_REQUESTED]: 'Alguém pediu para falar com uma pessoa',
	[StopKind.APPROVAL_NEEDED]: 'Uma ação precisa da sua aprovação',
	[StopKind.AUTH_REQUIRED]: 'O CLI do agente precisa que você entre de novo',
	[StopKind.PERMISSION_DENIED]: 'Uma ação foi barrada pelo filtro de permissões — ela precisa da sua aprovação',
	// Fase 3 (main), portado na 0.13.6: o título genérico das perguntas da issue. O cartão mostra a PERGUNTA
	// (o `ask`), e o aviso no grupo sai pelo formato da pergunta — este título só aparece onde nenhum dos dois cabe.
	[StopKind.DECISION_REQUESTED]: 'Uma tarefa precisa de uma decisão',
	[StopKind.QUESTION_ASKED]: 'Uma tarefa fez uma pergunta',
	[StopKind.STALLED]: 'Uma tarefa parou sem dizer o que falta',
}

/**
 * As frases inglesas são as MESMAS que viviam hardcoded em `RecordStopFromExecution` — este catálogo
 * as adota em vez de inventar copy nova, e só acrescenta o par em português.
 */
const STOP_TITLES_EN: Record<StopKind, string> = {
	[StopKind.SERVER_ERROR]: 'Server error — the agent hit an API limit or outage',
	[StopKind.BLOCKED_BY_CLASSIFICATION]: 'Reply blocked by classification',
	[StopKind.HUMAN_REQUESTED]: 'A participant asked for a human',
	[StopKind.APPROVAL_NEEDED]: 'An action needs your approval',
	[StopKind.AUTH_REQUIRED]: 'The agent CLI needs you to sign in again',
	[StopKind.PERMISSION_DENIED]: 'An action was blocked by the permission filter — it needs your approval',
	[StopKind.DECISION_REQUESTED]: 'A task needs a decision',
	[StopKind.QUESTION_ASKED]: 'A task asked a question',
	[StopKind.STALLED]: 'A task stopped without saying what it needs',
}

/** O verbo do eco de uma ação feita pelo painel (fase 2, item 6b). */
const PANEL_ECHO_PT: Record<PanelActionEcho, string> = {
	[PanelActionEcho.PAUSED]: 'pausou',
	[PanelActionEcho.RESUMED]: 'retomou',
	[PanelActionEcho.STEERED]: 'orientou',
	[PanelActionEcho.APPROVED]: 'aprovou',
	[PanelActionEcho.DENIED]: 'recusou',
	[PanelActionEcho.ANSWERED]: 'respondeu',
}

const PANEL_ECHO_EN: Record<PanelActionEcho, string> = {
	[PanelActionEcho.PAUSED]: 'paused',
	[PanelActionEcho.RESUMED]: 'resumed',
	[PanelActionEcho.STEERED]: 'steered',
	[PanelActionEcho.APPROVED]: 'approved',
	[PanelActionEcho.DENIED]: 'denied',
	[PanelActionEcho.ANSWERED]: 'answered',
}

interface PanelEchoParams {
	name: string
	key: string
	echo: PanelActionEcho
}

/** Hora e minuto no fuso desta máquina — o daemon roda no computador do operador. */
function clock(locale: string, at: Date): string {
	return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at)
}

/** Dia e mês no fuso desta máquina. */
function day(locale: string, at: Date): string {
	return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' }).format(at)
}

/**
 * Quando a fila volta, dito de um jeito que não engana: só a hora quando é hoje, dia e hora quando não é.
 *
 * Medido em 2026-11-11: uma janela SEMANAL virou "eu volto a responder às 00:00" — e o grupo leu meia-noite
 * daquele dia, quando era dali a seis dias.
 */
function whenPt(at: Date, now: Date): string {
	return day('pt-BR', at) === day('pt-BR', now) ? `às ${clock('pt-BR', at)}` : `em ${day('pt-BR', at)} às ${clock('pt-BR', at)}`
}

function whenEn(at: Date, now: Date): string {
	return day('en-US', at) === day('en-US', now) ? `at ${clock('en-US', at)}` : `on ${day('en-US', at)} at ${clock('en-US', at)}`
}

/**
 * A pergunta de uma tarefa no grupo (0.13.6, perguntas com recomendada — o formato LITERAL da spec
 * `.specs/2026-11-30-perguntas-com-recomendada-design.md`, "Formato no grupo"; o teste compara).
 *
 * `number` só vem quando a tarefa tem mais de uma pergunta aberta (é o `seq` da pergunta); `deadlineMinutes`
 * só vem numa pergunta com recomendada (`QUESTION_ASKED`) — sem ele a tarefa fica parada até alguém responder.
 */
export interface AskChannelParams {
	key: string
	number?: number
	question: string
	options: readonly { id: string; label: string }[]
	/** A recomendada (⭐) — o que a tarefa segue quando ninguém responde no prazo. */
	recommended?: AskDefault
	deadlineMinutes?: number
}

/** Um prazo como as pessoas leem: `15 min`, `2 h`, `1 h 30 min`. */
function duration(minutes: number): string {
	const hours = Math.floor(minutes / 60)
	const rest = minutes % 60
	if (hours === 0) return `${rest} min`
	return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** As partes da mensagem que não dependem do idioma: a pergunta, as alternativas e o que se responde. */
function askParts(p: AskChannelParams): { question: string; options: string; answers: string; fallback: string | undefined } {
	const prefix = p.number === undefined ? '' : `${p.number}`
	const star = (id: string) => (p.recommended?.kind === AskAnswerKind.OPTION && p.recommended.optionId === id ? ' ⭐' : '')
	const fallback =
		p.recommended === undefined
			? undefined
			: p.recommended.kind === AskAnswerKind.OPTION
				? p.recommended.optionId
				: `"${p.recommended.text}"`
	return {
		question: p.number === undefined ? p.question : `${p.number}. ${p.question}`,
		// Uma alternativa por linha, com LINHA EM BRANCO entre elas (decisão do dono, 25/11).
		options: p.options.map(option => `${option.id}) ${option.label}${star(option.id)}`).join('\n\n'),
		answers: p.options.map(option => `${prefix}${option.id}`).join(', '),
		fallback,
	}
}

function askMessage(
	p: AskChannelParams,
	words: {
		needs: string
		deadline: (dur: string, fallback: string) => string
		blocked: string
		reply: (answers: string) => string
		replyFree: string
	},
): string {
	const parts = askParts(p)
	const blocks = [`❓ ${p.key} ${words.needs}`, parts.question]
	if (parts.options.length > 0) blocks.push(parts.options)
	blocks.push(
		p.deadlineMinutes !== undefined && parts.fallback !== undefined
			? words.deadline(duration(p.deadlineMinutes), parts.fallback)
			: words.blocked,
	)
	blocks.push(parts.answers.length > 0 ? words.reply(parts.answers) : words.replyFree)
	return blocks.join('\n\n')
}

/** Até onde o lembrete cita a pergunta — o resto vira `…` (a mensagem citada tem a pergunta inteira). */
const QUESTION_EXCERPT_MAX = 80

/** Uma pergunta como o lembrete a cita — curta, numa linha só. */
function shortQuestion(question: string): string {
	const line = question.replace(/\s+/gu, ' ').trim()
	return line.length <= QUESTION_EXCERPT_MAX ? line : `${line.slice(0, QUESTION_EXCERPT_MAX - 1).trimEnd()}…`
}

/** A resposta anotada (0.13.6, fatia A2): `answer` já vem como o grupo lê — `A) Publicar agora` ou o texto. */
interface AskAnsweredParams {
	key: string
	answer: string
}

/** O prazo que passou sem resposta — `deadlineMinutes` ausente quando a entrega da pergunta não ficou registrada. */
interface AskDefaultAppliedParams {
	deadlineMinutes?: number
	answer: string
}

interface AskReminderParams {
	key: string
	question: string
}

interface ProviderPausedParams {
	until: Date
	now: Date
}

const PT_MESSAGES = {
	stopTitle: (p: { kind: StopKind }) => STOP_TITLES_PT[p.kind],
	/**
	 * O aviso que chega no celular. Duas metades com donos diferentes: a nossa frase, que traduz porque
	 * o `StopKind` é vocabulário nosso; e o `detail`, escrito pelo provider, que vai VERBATIM.
	 *
	 * Traduzir o detail exigiria classificar string de erro de terceiro — frágil por natureza e quebra
	 * em silêncio quando o provider muda o texto. E é justamente ali que mora a informação acionável:
	 * no episódio que originou esta feature, o horário em que o limite resetava estava no detail.
	 */
	stopChannelNotice: (p: { kind: StopKind; detail: string }) =>
		p.detail.length > 0 ? `${STOP_TITLES_PT[p.kind]}.\n\n${p.detail}` : `${STOP_TITLES_PT[p.kind]}.`,
	/**
	 * O aviso de que a fila parou porque a conta do provedor bateu o limite de uso. Diferente de um stop:
	 * não há nada para o operador resolver — só esperar. O horário vem do instante ESTRUTURADO que o CLI
	 * informou (`rate_limit_info.resetsAt`), no fuso desta máquina, que é a do operador.
	 */
	providerPausedNotice: (p: ProviderPausedParams) =>
		`Atingi o limite de uso da conta do provedor do agente. As mensagens estão na fila e eu volto a responder ${whenPt(p.until, p.now)}.`,
	/**
	 * O código que confirma, no painel da nuvem, quem a pessoa é (fase 2, item 6a). Vai por DM só para
	 * ela; nunca entra no transcript nem na fila de comandos.
	 */
	panelCode: (p: { code: string }) => `Seu código do painel do codm: ${p.code} — vale 10 min.`,
	/**
	 * O eco no grupo de uma ação feita pelo painel (fase 2, item 6b, decisão do dono): uma linha curta,
	 * quem e o quê — nunca o texto de uma orientação, que foi para a sessão da issue e não para a sala.
	 */
	panelActionEcho: (p: PanelEchoParams) => `${p.name} ${PANEL_ECHO_PT[p.echo]} ${p.key} pelo painel`,
	/** A pergunta de uma tarefa no grupo (0.13.6) — ver `AskChannelParams`. */
	askChannelMessage: (p: AskChannelParams) =>
		askMessage(p, {
			needs: 'precisa de uma resposta',
			deadline: (dur, fallback) => `Sem resposta em ${dur}, sigo com ${fallback}.`,
			blocked: '🔒 Parada até alguém responder.',
			reply: answers => `Responda citando esta mensagem: ${answers} — ou escreva outra resposta.`,
			replyFree: 'Responda citando esta mensagem.',
		}),
	/** A resposta lida no grupo (citando a pergunta, ou `1A`) — a confirmação curta de que foi anotada. */
	askAnswered: (p: AskAnsweredParams) => `✅ Anotado para ${p.key}: ${p.answer} — seguindo.`,
	/** O prazo de uma pergunta com recomendada passou: a tarefa segue com a recomendada (responde à pergunta). */
	askDefaultApplied: (p: AskDefaultAppliedParams) =>
		p.deadlineMinutes === undefined
			? `⏱️ Sem resposta no prazo, sigo com ${p.answer}.`
			: `⏱️ Sem resposta em ${duration(p.deadlineMinutes)}, sigo com ${p.answer}.`,
	/** O lembrete de uma pergunta sem recomendada (🔒), a cada 4 h enquanto ninguém responde. */
	askReminder: (p: AskReminderParams) =>
		`🔒 ${p.key} continua parada esperando resposta: "${shortQuestion(p.question)}" — responda citando a mensagem da pergunta.`,
}

export const THREAD_MESSAGES = defineMessages<typeof PT_MESSAGES>({
	[Language.PT_BR]: PT_MESSAGES,
	[Language.EN_US]: {
		stopTitle: p => STOP_TITLES_EN[p.kind],
		stopChannelNotice: p => (p.detail.length > 0 ? `${STOP_TITLES_EN[p.kind]}.\n\n${p.detail}` : `${STOP_TITLES_EN[p.kind]}.`),
		providerPausedNotice: p =>
			`I hit the usage limit of the agent's provider account. Messages are queued and I'll answer again ${whenEn(p.until, p.now)}.`,
		panelCode: p => `Your codm panel code: ${p.code} — valid for 10 min.`,
		panelActionEcho: p => `${p.name} ${PANEL_ECHO_EN[p.echo]} ${p.key} from the panel`,
		askChannelMessage: p =>
			askMessage(p, {
				needs: 'needs an answer',
				deadline: (dur, fallback) => `Without an answer in ${dur}, I'll go with ${fallback}.`,
				blocked: '🔒 Stopped until someone answers.',
				reply: answers => `Reply quoting this message: ${answers} — or write another answer.`,
				replyFree: 'Reply quoting this message.',
			}),
		askAnswered: p => `✅ Noted for ${p.key}: ${p.answer} — moving on.`,
		askDefaultApplied: p =>
			p.deadlineMinutes === undefined
				? `⏱️ No answer in time, going with ${p.answer}.`
				: `⏱️ No answer in ${duration(p.deadlineMinutes)}, going with ${p.answer}.`,
		askReminder: p =>
			`🔒 ${p.key} is still stopped waiting for an answer: "${shortQuestion(p.question)}" — reply quoting the question message.`,
	},
})
