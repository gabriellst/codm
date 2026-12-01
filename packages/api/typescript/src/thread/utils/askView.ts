import { AskAnswerKind, StopKind } from '@codm/contracts-typescript/wire/enums'
import type { StopAnswer, StopAsk } from '@shared/objects'
import type { AskReply, AskView } from '@shared/schemas'
import { askCode, labelOfAnswer } from '@shared/utils/askCode'
import type { Stop } from '../entities/Thread'
import { ASKED_AS, type AskStopKind } from '../objects/StopAsk'

// PORTED from main (fase 3) for 0.13.6 — perguntas com recomendada. Two differences, both from the frozen
// contract (`.specs/2026-11-30-perguntas-com-recomendada-design.md`): the view carries the ask's NUMBER
// within its issue (`seq`) and, on a question, WHICH option is the recommended one (`defaultOptionId`); and
// `releaseRequired` is always false on this line — whoever may talk to the agent answers ("quem responder
// destrava"), since no ask here declares an effect.

/** The stop facts an ask's view is built from — what the console's read and the panel's roster both hold. */
export type AskedStop = Pick<Stop, 'kind' | 'ask' | 'seq' | 'dueAt'>

/** How a person answers this ask: its options as buttons, or — when it offers none — their own words. */
export function askReplyOf(ask: StopAsk): AskReply {
	const [first, ...rest] = ask.options
	return first ? { kind: AskAnswerKind.OPTION, options: [first, ...rest] } : { kind: AskAnswerKind.TEXT }
}

/** One view per ask kind — total over the kinds that ask, so a new one decides here what people see. */
const VIEW_OF: { [K in AskStopKind]: (stop: AskedStop & { ask: StopAsk }, code: string) => Extract<AskView, { kind: K }> } = {
	[StopKind.DECISION_REQUESTED]: (stop, code) => ({
		kind: StopKind.DECISION_REQUESTED,
		code,
		question: stop.ask.question,
		reply: askReplyOf(stop.ask),
		releaseRequired: false,
		number: stop.seq,
	}),
	[StopKind.QUESTION_ASKED]: (stop, code) => ({
		kind: StopKind.QUESTION_ASKED,
		code,
		question: stop.ask.question,
		reply: askReplyOf(stop.ask),
		// A question always carries a default (`StopAsk` refuses one without); the empty label is the honest
		// fallback for a row written by hand, never a guess.
		defaultLabel: stop.ask.default ? labelOfAnswer(stop.ask, stop.ask.default) : '',
		dueAt: stop.dueAt?.toISOString(),
		number: stop.seq,
		defaultOptionId: stop.ask.default?.kind === AskAnswerKind.OPTION ? stop.ask.default.optionId : undefined,
	}),
}

/**
 * An open stop's ask as a person sees it where they answer it — the cloud panel (and, from A2, the console's
 * Needs-you card). `undefined` for a stop that asks nothing (a transport stop, a stall, the legacy kinds):
 * those keep their bare resolution buttons.
 */
export function askViewOf(stop: AskedStop, issueKey: string): AskView | undefined {
	const asked = ASKED_AS[stop.kind]
	if (!asked || !stop.ask) return undefined
	return VIEW_OF[asked]({ ...stop, ask: stop.ask }, askCode(issueKey, stop.seq))
}

/**
 * An answer as the group and the agent read it (0.13.6 slice A2) — `A) Publicar agora` for an option, exactly
 * as the question listed it; the person's own words for "Outro"; the recommended option for a default applied.
 */
export function answerLineOf(ask: StopAsk | undefined, answer: StopAnswer): string {
	const chosen = answer.kind === AskAnswerKind.DEFAULT ? answer.default : answer
	const label = labelOfAnswer(ask, answer)
	return chosen.kind === AskAnswerKind.OPTION ? `${chosen.optionId}) ${label}` : label
}
