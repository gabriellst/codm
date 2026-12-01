import { injectable } from 'tsyringe-neo'
import { BaseError, CommandQueue, Handler, LoggingService, tryCatchAsync, z } from '@codm/core-typescript'
import { AskAnswerKind, MessageAuthor, PermissionPosture, StopResolution, TranscriptKind } from '@codm/contracts-typescript/wire/enums'
import { CloudSession } from '@shared/services/CloudSession'
import { resolveThreadLanguage } from '@shared/i18n/messages'
import { IssueHold } from '@issue/services/IssueHold'
import type { Stop } from '../entities/Thread'
import { ThreadRepository } from '../repositories/ThreadRepository'
import { ConsumedMessageRepository } from '../repositories/ConsumedMessageRepository'
import { ChannelConnectivity } from '../services/ChannelConnectivity'
import { OpenIssuesReader } from '../services/OpenIssuesReader'
import { THREAD_MESSAGES } from '../i18n/messages'
import { answerLineOf } from '../utils/askView'
import type { DomainErrors } from '../errors'
import type { DeliverChannelMessage } from './DeliverChannelMessage'

export const ApplyDueQuestionDefaultsInputSchema = z.object({
	/** The instant the sweep judges against — handed in (the core has no clock), so a test never sleeps. */
	now: z.date().optional(),
})
export const ApplyDueQuestionDefaultsOutputSchema = z.object({
	/** The questions that went on with their recommended option this tick. */
	appliedStopIds: z.array(z.uuid()),
	/** Due, but not now: the task is held, the channel is down, or an answer won. */
	waitingStopIds: z.array(z.uuid()),
})

/** How often the sweep runs — the deadline is counted in minutes (15 min..48 h), so a minute late is the worst case. */
export const APPLY_DUE_QUESTION_DEFAULTS_INTERVAL_MS = 60 * 1000

/**
 * How long the channel must have been listening before a default is applied: after a reconnect — or a daemon
 * restart, which every update does twice — the gateway replays the backlog, and an answer people sent IN TIME
 * must win over "sigo com A" (main's grace, 2 min).
 */
export const APPLY_DEFAULT_GRACE_AFTER_RECONNECT_MS = 2 * 60 * 1000

/** When this daemon started — a restart is a reconnect even when the gateway's row still says CONNECTED. */
const DAEMON_STARTED_AT = new Date()

/** Why a due question is not applied on this tick — it stays due and the next tick asks again. */
type Wait = 'HELD' | 'NOT_LISTENING' | 'GONE' | 'ANSWERED'

/**
 * THE DEADLINE OF A QUESTION (0.13.6 slice A2, ported from main's fase 3) — a question with a recommended option
 * (⭐), delivered to the group and left unanswered past its deadline, goes on with the recommended option.
 *
 * ### Persisted state + a repeated sweep, never a timer
 * The deadline is a column (`issue_stops.due_at`, set once when the gateway accepted the message carrying the
 * question — `DeliverChannelMessage.recordOutbound`), and this job reads `findDueAsks(now)` every minute. A
 * restart forgets nothing: the next tick finds the same rows. A deadline missed while the daemon was off is
 * applied LATE, never skipped — skipping would leave the task stuck forever.
 *
 * ### What waits
 *  - a task HELD (paused, or its group paused — `IssueHold`): the default is not an excuse to move held work;
 *  - a channel not connected, or connected for less than `APPLY_DEFAULT_GRACE_AFTER_RECONNECT_MS`: the answer may
 *    be in the backlog the reconnect is replaying, and the notice could not reach the group anyway. "Listening
 *    since" is the later of the gateway's CONNECTED write (`ChannelConnectivity.connectedSince`) and this
 *    daemon's start;
 *  - a question someone answered first — the stop is re-read in the write transaction, and the conditional
 *    UPDATE is the backstop (`STOP_ALREADY_RESOLVED` ⇒ lost the race, nothing of this attempt lands).
 *
 * ### What it leaves
 * The resolution `DEFAULT_APPLIED` with the recorded answer `{ kind: DEFAULT }` (`thread.stop_resolved` →
 * `ResumeIssueOnStopResolved` tells the session to go on with the recommended option, queued even with other
 * work pending) and ONE notice in the group, as a reply to the question: `⏱️ Sem resposta em 2 h, sigo com
 * A) Publicar agora.` Every question in its own transaction, so one failure never holds the rest.
 */
@injectable()
export class ApplyDueQuestionDefaults extends Handler<
	typeof ApplyDueQuestionDefaultsInputSchema,
	typeof ApplyDueQuestionDefaultsOutputSchema
> {
	readonly name = 'apply_due_question_defaults' as const
	readonly inputSchema = ApplyDueQuestionDefaultsInputSchema
	readonly outputSchema = ApplyDueQuestionDefaultsOutputSchema

	/** The cadence, on the job it governs (T1.4). */
	static readonly repeat = { every: APPLY_DUE_QUESTION_DEFAULTS_INTERVAL_MS }

	constructor(
		private readonly threads: ThreadRepository,
		private readonly openIssues: OpenIssuesReader,
		private readonly hold: IssueHold,
		private readonly connectivity: ChannelConnectivity,
		private readonly consumed: ConsumedMessageRepository,
		private readonly session: CloudSession,
		private readonly commands: CommandQueue,
		private readonly logging: LoggingService,
	) {
		super()
	}

	protected async handle(input: this['input']): Promise<this['output']> {
		const now = input.now ?? new Date()
		const appliedStopIds: string[] = []
		const waitingStopIds: string[] = []
		for (const stop of await this.threads.findDueAsks(now)) {
			const outcome = await tryCatchAsync(() => this.apply(stop, now))
			if (outcome.success && outcome.data === 'APPLIED') {
				appliedStopIds.push(stop.stopId)
				continue
			}
			waitingStopIds.push(stop.stopId)
			if (
				!outcome.success &&
				!(outcome.error instanceof BaseError && outcome.error.name === ('STOP_ALREADY_RESOLVED' satisfies DomainErrors))
			) {
				this.logging.info({ content: { message: 'question default not applied', stopId: stop.stopId, reason: outcome.error.message } })
			}
		}
		return { appliedStopIds, waitingStopIds }
	}

	private async apply(due: Stop, now: Date): Promise<'APPLIED' | Wait> {
		if (!due.issueId || (await this.hold.isHeld(due.issueId))) return 'HELD'
		const thread = await this.threads.findById(due.threadId)
		// Only a task still OPEN goes on — the seam the resume reads, so the notice never promises a resume nobody runs.
		const issue = (await this.openIssues.openIssues(due.threadId)).find(open => open.issueId === due.issueId)
		if (!thread || thread.deletedAt || !issue) return 'GONE'
		const connectedSince = await this.connectivity.connectedSince(thread.channelId)
		if (!connectedSince) return 'NOT_LISTENING'
		const listeningSince = Math.max(connectedSince.getTime(), DAEMON_STARTED_AT.getTime())
		if (now.getTime() - listeningSince < APPLY_DEFAULT_GRACE_AFTER_RECONNECT_MS) return 'NOT_LISTENING'

		// Outside the transaction (the cloud session may do I/O), and never a reason not to apply: a session that
		// cannot answer leaves the default language.
		const identity = thread.language ? undefined : await tryCatchAsync(() => this.session.identity())
		const language = resolveThreadLanguage(thread.language, identity?.success ? identity.data?.user.language : undefined)
		// The deadline the group was promised — counted, like `dueAt`, from the moment the gateway accepted the
		// question (`deliveredAt`); and the question's own message, which the notice replies to.
		const deliveredAt = due.askEntryId ? await this.consumed.deliveredAt(due.askEntryId) : undefined
		const questionMessageId = due.askEntryId ? await this.consumed.findPlatformId(due.askEntryId) : undefined
		const deadlineMinutes = deliveredAt && due.dueAt ? Math.round((due.dueAt.getTime() - deliveredAt.getTime()) / 60_000) : undefined

		return this.withTransaction(undefined, async tx => {
			const stop = await this.threads.findStop(due.stopId, tx)
			const current = await this.threads.findById(due.threadId, tx)
			if (!stop || stop.resolvedAt || !current) return 'ANSWERED'

			// Nobody answered: the default is nobody's answer, so the resume never elevates (AUTO).
			current.resolveStop(stop, StopResolution.DEFAULT_APPLIED, PermissionPosture.AUTO, { now })
			const fallback = stop.ask?.default
			const notice = current.recordEntry({
				kind: TranscriptKind.SYSTEM,
				text: THREAD_MESSAGES.askDefaultApplied(language, {
					deadlineMinutes: deadlineMinutes && deadlineMinutes > 0 ? deadlineMinutes : undefined,
					answer: fallback ? answerLineOf(stop.ask, { kind: AskAnswerKind.DEFAULT, default: fallback }) : '',
				}),
				issueId: issue.issueId,
				quotedEntry: stop.askEntryId ? { entryId: stop.askEntryId, threadId: current.id.value } : undefined,
				at: now,
			})
			await this.threads.save(current, tx)
			await this.commands.enqueueCommand<DeliverChannelMessage>(
				'deliver_channel_message',
				{
					ownerId: current.ownerId,
					channelId: current.channelId,
					contactExternalId: current.contactRef.externalId,
					text: notice.text,
					author: MessageAuthor.SYSTEM,
					quotedMessageId: questionMessageId,
					replyEntryId: notice.entryId,
					replyThreadId: current.id.value,
					reactionsEnabled: current.reactionsEnabled,
				},
				{ jobId: notice.entryId },
				tx,
			)
			await this.domainEventRepository.saveMany(current.pullDomainEvents(), tx)
			return 'APPLIED'
		})
	}
}
