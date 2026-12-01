import { injectable } from 'tsyringe-neo'
import { BaseError, Handler, z } from '@codm/core-typescript'
import type { Transaction } from '@codm/core-typescript'
import { StopResolution } from '@codm/contracts-typescript/wire/enums'
import { AskAnswerSchema } from '@shared/objects'
import { ThreadRepository } from '../repositories/ThreadRepository'
import type { ApplicationErrors } from '../errors'

export const AnswerStopInputSchema = z.object({
	ownerId: z.uuid(),
	stopId: z.uuid(),
	/** A person's answer — one of the ask's options, or free text ("Outro", always admissible). */
	answer: AskAnswerSchema,
	/**
	 * WHO answered, as the thread's roster knows them — the address of someone in the group, the panel member's
	 * roster id, or `operator` for the console. Decides whether they may answer (`Thread.mayAct`) and the
	 * posture the resume runs under.
	 */
	answeredBy: z.string().min(1),
	/**
	 * The conversation the caller is confined to — the group a reply was typed in, the panel's group. A stop of
	 * another conversation is refused exactly like a missing one. Absent for the console, which is the owner's.
	 */
	threadId: z.uuid().optional(),
})
export const AnswerStopOutputSchema = z.void()

/**
 * Answer an issue's ask — a decision or a question — with an option or free text (fase 3 of main, ported in
 * 0.13.6 slice A2, `.specs/2026-11-30-perguntas-com-recomendada-design.md`).
 *
 * THE ONE DOOR THAT CARRIES THE ANSWER. `ResolveStop` is the bare door (a resolution by its name alone) and
 * refuses `ANSWER`, because an answer without the answer means nothing. Every place a person answers comes
 * through here: the console (`POST /stops/:stopId/answer`), the group (a quoted reply, or `1A` when only one
 * task has open asks — `IngestChannelMessage`, inside its own transaction) and the panel's `ANSWER_ASK`.
 *
 * WHO MAY ANSWER (rule 6 of the spec, "quem responder destrava"): anyone who may act on the conversation's work
 * (`Thread.mayAct`) — no ask on this line declares an effect, so there is no release gate (`releaseRequired` is
 * always false). A muted participant answers nothing (`PARTICIPANT_CANNOT_ACT`).
 *
 * THE FIRST ANSWER WINS. The stop is read INSIDE the transaction and the aggregate refuses a stop already
 * answered (`STOP_ALREADY_RESOLVED`); the conditional UPDATE of `ThreadRepository.save` is the backstop, so of
 * two concurrent answers only the first one lands — and only it resumes the issue.
 *
 * The answer reaches the session through `thread.stop_resolved` → `ResumeIssueOnStopResolved`, which always
 * queues the resume for an answer, with the question and what was answered.
 */
@injectable()
export class AnswerStop extends Handler<typeof AnswerStopInputSchema, typeof AnswerStopOutputSchema> {
	readonly name = 'answer_stop' as const
	readonly inputSchema = AnswerStopInputSchema
	readonly outputSchema = AnswerStopOutputSchema

	constructor(private readonly threads: ThreadRepository) {
		super()
	}

	protected async handle(input: this['input'], tx?: Transaction): Promise<void> {
		await this.withTransaction(tx, async tx => {
			const stop = await this.threads.findStop(input.stopId, tx)
			if (!stop || stop.ownerId !== input.ownerId || (input.threadId !== undefined && stop.threadId !== input.threadId)) {
				throw new BaseError<ApplicationErrors>('STOP_NOT_FOUND', `no stop ${input.stopId}`)
			}
			const thread = await this.threads.findById(stop.threadId, tx)
			if (!thread) throw new BaseError<ApplicationErrors>('THREAD_NOT_FOUND', `no thread ${stop.threadId}`)
			if (!thread.mayAct(input.answeredBy)) {
				throw new BaseError<ApplicationErrors>('PARTICIPANT_CANNOT_ACT', `this participant may not answer stop ${stop.stopId}`)
			}

			// The resume runs with the posture of whoever answered (Decision 7, `RESUMES_WITH_RESOLVER_POSTURE`).
			thread.resolveStop(stop, StopResolution.ANSWER, thread.postureOf(input.answeredBy), {
				answer: input.answer,
				answeredBy: input.answeredBy,
			})
			await this.threads.save(thread, tx)
			await this.domainEventRepository.saveMany(thread.pullDomainEvents(), tx)
		})
	}
}
