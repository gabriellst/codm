import { BaseError, BaseValueObject, z } from '@codm/core-typescript'
import type Z from 'zod'
import { AskAnswerKind, StopKind } from '@codm/contracts-typescript/wire/enums'
import { ASK_OPTIONS_MAX, StopAskSchema, type AskAnswer, type AskDefault, type StopAsk as StopAskShape } from '@shared/objects'
import type { DomainErrors } from '../errors'

// PORTED from main (fase 3) for 0.13.6 — "perguntas com recomendada e Outro"
// (`.specs/2026-11-30-perguntas-com-recomendada-design.md`). Two adaptations, both from the frozen contract:
// the deadline is the agent's to ask for (15 min..48 h, 2 h by default) instead of main's fixed 15 min, and
// the agent's `AskOperator` declares options as LABELS — this value object mints their ids (`withOptions`).

/**
 * The two stop kinds that carry an ASK (fase 3) — a decision, and a question with a default and a deadline.
 * Every other kind (transport stops, the reconciler's STALLED, the legacy HUMAN_REQUESTED/APPROVAL_NEEDED,
 * PERMISSION_DENIED) is raised without one.
 */
export const ASK_STOP_KINDS = [StopKind.DECISION_REQUESTED, StopKind.QUESTION_ASKED] as const
export type AskStopKind = (typeof ASK_STOP_KINDS)[number]

/**
 * Which kind a stop fact must carry an ask for — and asks to be raised as. Total over `StopKind`: a kind
 * added to the contract decides here whether it is an ask. `undefined` ⇒ raised without one.
 */
export const ASKED_AS: Record<StopKind, AskStopKind | undefined> = {
	[StopKind.DECISION_REQUESTED]: StopKind.DECISION_REQUESTED,
	[StopKind.QUESTION_ASKED]: StopKind.QUESTION_ASKED,
	[StopKind.SERVER_ERROR]: undefined,
	[StopKind.BLOCKED_BY_CLASSIFICATION]: undefined,
	[StopKind.HUMAN_REQUESTED]: undefined,
	[StopKind.APPROVAL_NEEDED]: undefined,
	[StopKind.AUTH_REQUIRED]: undefined,
	[StopKind.PERMISSION_DENIED]: undefined,
	[StopKind.STALLED]: undefined,
}

/**
 * The ids an ask's options get, in the order the agent listed them — the `A` of "1A". One per option the
 * ask may offer (`ASK_OPTIONS_MAX`), so the list and the limit can never disagree.
 */
export const ASK_OPTION_IDS = ['A', 'B', 'C', 'D', 'E', 'F'] as const satisfies readonly string[] & { length: typeof ASK_OPTIONS_MAX }
export type AskOptionId = (typeof ASK_OPTION_IDS)[number]

/** The fewest options an ask with alternatives lists — one option is not a choice ("Outro" is always there). */
export const ASK_OPTIONS_MIN = 2

/**
 * How long a question waits for somebody before it goes on with its recommended option — counted from the
 * moment the message carrying it is accepted by the gateway, never from when the issue asked. The agent may
 * ask for another, within the bounds below (decisão do dono, 30/11: 2 h by default, 15 min..48 h).
 */
export const QUESTION_DEADLINE_DEFAULT_MINUTES = 120
export const QUESTION_DEADLINE_MIN_MINUTES = 15
export const QUESTION_DEADLINE_MAX_MINUTES = 48 * 60
export const QuestionDeadlineMinutesSchema = z.number().int().min(QUESTION_DEADLINE_MIN_MINUTES).max(QUESTION_DEADLINE_MAX_MINUTES)

/** The deadline of a question delivered at `deliveredAt` — the one place the minutes are added. */
export function askDueAt(deliveredAt: Date, deadlineMinutes: number = QUESTION_DEADLINE_DEFAULT_MINUTES): Date {
	return new Date(deliveredAt.getTime() + deadlineMinutes * 60 * 1000)
}

/** Whether an answer naming an option names one this ask offers. A TEXT answer ("Outro") is always admissible. */
export function admitsAnswer(ask: StopAskShape, answer: AskAnswer | AskDefault): boolean {
	return answer.kind === AskAnswerKind.TEXT || ask.options.some(option => option.id === answer.optionId)
}

/**
 * The ask as the issue put it, plus what it ASKED to be (`requested`). The cross-field invariants the wire
 * schema deliberately leaves out (it is registered on the public OpenAPI, so it carries no `.refine()`) live
 * here, where a violation is a named domain error:
 * - option ids are unique — an answer names ONE option;
 * - an OPTION default names an option of this ask (a `recommended` that is not one is `ASK_OPTION_UNKNOWN`);
 * - a question carries a default — "a question without a default does not exist" (§6.1). A question with a
 *   declared effect is exempt: it escalates to a decision, which waits for a person, so it never applies one.
 */
export const StopAskObjectSchema = StopAskSchema.extend({ requested: z.enum(ASK_STOP_KINDS) })
	.refine(ask => new Set(ask.options.map(option => option.id)).size === ask.options.length, {
		error: 'ASK_OPTIONS_DUPLICATED' satisfies DomainErrors,
	})
	.refine(ask => ask.default === undefined || admitsAnswer(ask, ask.default), { error: 'ASK_OPTION_UNKNOWN' satisfies DomainErrors })
	.refine(ask => ask.requested !== StopKind.QUESTION_ASKED || ask.effects.length > 0 || ask.default !== undefined, {
		error: 'ASK_DEFAULT_REQUIRED' satisfies DomainErrors,
	})

/**
 * `StopAsk` (value object, fase 3) — what an issue asks the group, validated, and the ONE owner of the
 * escalation rule (§6.1): any declared effect makes the ask a `DECISION_REQUESTED` — no default, no deadline.
 * On the 0.13 line no ask declares an effect (`effects` is always `[]`), so the kind is the requested one.
 */
export class StopAsk extends BaseValueObject<typeof StopAskObjectSchema> {
	static override schema = StopAskObjectSchema

	/**
	 * The ask a stop fact of `kind` carries — refused (`INVALID_REQUEST`) when that kind does not ask
	 * (`ASKED_AS`): a question attached to a server error is a malformed fact, not a question.
	 */
	static forKind(kind: StopKind, ask: StopAskShape): StopAsk {
		const requested = ASKED_AS[kind]
		if (!requested) throw new BaseError<DomainErrors>('INVALID_REQUEST', `a ${kind} stop takes no ask`)
		return new StopAsk({ ...ask, requested })
	}

	/**
	 * The ask the agent's `AskOperator` declares (0.13.6): option LABELS, ids `A`, `B`, … minted in the order
	 * listed, and optionally the one it RECOMMENDS. With a recommendation it is a question (it goes on with
	 * the recommended option when nobody answers in time); without one, a decision (the issue waits for a
	 * person). A recommendation that names no option is `ASK_OPTION_UNKNOWN` — synchronously, on the call.
	 */
	static withOptions(input: { question: string; labels: readonly string[]; recommended?: string }): StopAsk {
		return new StopAsk({
			requested: input.recommended === undefined ? StopKind.DECISION_REQUESTED : StopKind.QUESTION_ASKED,
			question: input.question,
			options: input.labels.map((label, index) => ({ id: ASK_OPTION_IDS[index] ?? String(index + 1), label })),
			default: input.recommended === undefined ? undefined : { kind: AskAnswerKind.OPTION, optionId: input.recommended },
			effects: [],
		})
	}

	/** The kind the stop is raised as — the requested one, escalated to a decision by any effect. */
	get kind(): AskStopKind {
		return this.effects.length > 0 ? StopKind.DECISION_REQUESTED : this.requested
	}

	/** What a question goes on with, as people read it — the option's label, or the default text. */
	defaultLabel(): string | undefined {
		const fallback = this.default
		if (!fallback) return undefined
		return fallback.kind === AskAnswerKind.TEXT ? fallback.text : this.options.find(option => option.id === fallback.optionId)?.label
	}

	/** The wire shape the stop row stores (and the console/panel read) — `requested` is not part of it. */
	toAsk(): StopAskShape {
		return StopAskSchema.parse({
			question: this.question,
			options: this.options,
			default: this.default,
			effects: this.effects,
			addresseeId: this.addresseeId,
		})
	}
}

export interface StopAsk extends Z.infer<typeof StopAskObjectSchema> {}
export type StopAskProps = Z.input<typeof StopAskObjectSchema>
