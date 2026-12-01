import { injectable } from 'tsyringe-neo'
import { uuidv7 } from 'uuidv7'
import { Handler, z } from '@codm/core-typescript'
import type { Transaction } from '@codm/core-typescript'
import { IssueHold } from '@issue/services/IssueHold'
import { StopKind } from '@codm/contracts-typescript/wire/enums'
import { ASK_OPTION_LABEL_MAX, ASK_OPTIONS_MAX, ASK_QUESTION_MAX } from '@shared/objects'
import { ASK_OPTION_IDS, ASK_OPTIONS_MIN, QuestionDeadlineMinutesSchema, StopAsk } from '@thread/objects'
import { AgentRunStopRaisedEvent } from '../events/AgentRunStopRaisedEvent'
import { FactSource } from '../enums'

export const AskOperatorInputSchema = z.object({
	ownerId: z.uuid(),
	issueId: z.uuid(),
	threadId: z.uuid(),
	question: z.string().trim().min(1).max(4000),
	/**
	 * 0.13.6 — perguntas com recomendada (`.specs/2026-11-30-perguntas-com-recomendada-design.md`). The
	 * alternatives, as short LABELS in the order they are offered: they become options `A`, `B`, … (2 to 6).
	 * People may always answer something else ("Outro") — that needs no option. Absent ⇒ the question of
	 * before: free text only, raised as HUMAN_REQUESTED, exactly as it always was.
	 */
	options: z.array(z.string().trim().min(1).max(ASK_OPTION_LABEL_MAX)).min(ASK_OPTIONS_MIN).max(ASK_OPTIONS_MAX).optional(),
	/**
	 * The option the agent RECOMMENDS (⭐), by its id. With one, the task goes on with it when nobody answers in
	 * time (QUESTION_ASKED); without one, the task waits for a person (DECISION_REQUESTED). An id that names no
	 * option — or a recommendation with no options — is refused (`ASK_OPTION_UNKNOWN`).
	 */
	recommended: z.enum(ASK_OPTION_IDS).optional(),
	/** How long to wait for an answer before going on with the recommended option — 15..2880 minutes, 2 h by default. */
	deadlineMinutes: QuestionDeadlineMinutesSchema.optional(),
	/**
	 * The issue whose RUN is calling, read off the run identity by the controller — absent for the
	 * orchestrator and the console. A held issue's run is refused here (ISSUE_PAUSED, `IssueHold`).
	 * Never part of the tool's arguments: the controller omits it from the body.
	 */
	actingIssueId: z.uuid().optional(),
})

export const AskOperatorOutputSchema = z.object({ delivered: z.literal(true), stopId: z.uuid() })

/**
 * The agent asks a human a question (GOAL-agent-abstraction §4.4; the tool is `AskOperator`).
 *
 * ### FIRE-AND-FORGET, and this is a correctness decision rather than an ergonomic one
 * The call returns AS SOON AS the question is durable. It does NOT wait for an answer. On a night
 * with nobody awake a blocking "wait for the human" tool would hang the run until the watchdog killed
 * it — the worst failure mode available, since the operator would wake to a dead run instead of a
 * question. The model is told, in the tool's own response text, not to expect an answer this turn and
 * to raise a stop if it genuinely cannot proceed.
 *
 * ### Why it is NOT the same operation as `RaiseStop`
 * The `kind` is fixed HERE, by the handler, at `HUMAN_REQUESTED` — the model does not choose it, and
 * the generated tool's `inputSchema` has no `kind` key to choose with (AC-6.10(c)). `RaiseStop`
 * carries `kind` in its body precisely because choosing it is the point there. One operation cannot
 * both accept and forbid the same key, which is why the design amendment's "three new operations" was
 * a miscount and there are four.
 *
 * ### It mints no new vocabulary
 * The same `AgentRunStopRaisedEvent`, the same bridge, the same frozen
 * `integration.thread.stop_raised`. The question travels as `detail`, and `MaterializeIssueFromExecution`
 * promotes it to the Needs-you card's TITLE because `kind === HUMAN_REQUESTED` — so the operator reads
 * the question itself rather than a generic "A participant asked for a human". Without the additive
 * `detail` field this phase adds to the frozen event, that whole paragraph would be an empty promise.
 */
@injectable()
export class AskOperator extends Handler<typeof AskOperatorInputSchema, typeof AskOperatorOutputSchema> {
	readonly name = 'ask_operator' as const
	readonly inputSchema = AskOperatorInputSchema
	readonly outputSchema = AskOperatorOutputSchema

	constructor(private readonly hold: IssueHold) {
		super()
	}

	protected async handle(input: this['input'], tx?: Transaction): Promise<this['output']> {
		// A HELD issue's run does not get to raise anything visible (fase 2, item 2 — pausa como comando).
		await this.hold.assertNotHeld(input.actingIssueId)
		const stopId = uuidv7()
		const asked = this.askOf(input)
		await this.withTransaction(tx, async tx => {
			await this.domainEventRepository.save(
				new AgentRunStopRaisedEvent({
					entityId: input.issueId,
					ownerId: input.ownerId,
					payload: {
						stopId,
						issueId: input.issueId,
						threadId: input.threadId,
						kind: asked.kind,
						detail: input.question,
						source: FactSource.DECLARED,
						ask: asked.toAsk(),
						// A deadline only means something on a question: a decision waits for a person.
						deadlineMinutes: asked.kind === StopKind.QUESTION_ASKED ? input.deadlineMinutes : undefined,
					},
				}),
				tx,
			)
		})
		return { delivered: true, stopId }
	}

	/**
	 * The ask, built SYNCHRONOUSLY on the tool call (0.13.6) — the thread's `StopAsk` value object validates it
	 * here, so a recommendation that names no option is refused to the model as a named error by the call
	 * itself. Discovered later by the thread's consumer, behind the outbox, the same mistake would be retried
	 * and dead-lettered after the tool had already answered `delivered: true`.
	 *
	 * The question is CUT to an ask's length (`ASK_QUESTION_MAX`) — the full words stay in the stop's `detail`.
	 *
	 * EVERY question is an ask (dono, 30/11: "a parte das perguntas não aparecem"): one asked without options is
	 * a 🔒 decision answered only by "Outro" — it shows in the panel's "Esperando resposta", is answered by a
	 * quoted reply and is reminded every 4 h, like any question with no recommended option.
	 */
	private askOf(input: this['input']): StopAsk {
		const question = input.question.length > ASK_QUESTION_MAX ? `${input.question.slice(0, ASK_QUESTION_MAX - 1)}…` : input.question
		return StopAsk.withOptions({ question, labels: input.options ?? [], recommended: input.recommended })
	}
}
