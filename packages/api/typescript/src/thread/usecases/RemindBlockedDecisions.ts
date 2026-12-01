import { injectable } from 'tsyringe-neo'
import { CommandQueue, Handler, LoggingService, tryCatchAsync, z } from '@codm/core-typescript'
import { MessageAuthor, TranscriptKind } from '@codm/contracts-typescript/wire/enums'
import { CloudSession } from '@shared/services/CloudSession'
import { resolveThreadLanguage } from '@shared/i18n/messages'
import type { Stop } from '../entities/Thread'
import { ThreadRepository } from '../repositories/ThreadRepository'
import { ConsumedMessageRepository } from '../repositories/ConsumedMessageRepository'
import { ChannelConnectivity } from '../services/ChannelConnectivity'
import { OpenIssuesReader } from '../services/OpenIssuesReader'
import { THREAD_MESSAGES } from '../i18n/messages'
import type { DeliverChannelMessage } from './DeliverChannelMessage'

export const RemindBlockedDecisionsInputSchema = z.object({
	/** The instant the sweep judges against — handed in (the core has no clock), so a test never sleeps. */
	now: z.date().optional(),
})
export const RemindBlockedDecisionsOutputSchema = z.object({
	/** The blocked asks reminded in the group this tick. */
	remindedStopIds: z.array(z.uuid()),
})

/** How long a blocked ask waits between two reminders — and before the first (decisão do dono: a cada 4 h). */
export const BLOCKED_REMINDER_EVERY_MS = 4 * 60 * 60 * 1000

/** How often the sweep looks — a reminder due every 4 h may come a few minutes late, never early. */
export const REMIND_BLOCKED_DECISIONS_INTERVAL_MS = 5 * 60 * 1000

/**
 * THE 🔒 REMINDER (0.13.6 slice A2, rule 3 of `.specs/2026-11-30-perguntas-com-recomendada-design.md`) — a
 * question WITHOUT a recommended option (`DECISION_REQUESTED`) blocks its task until somebody answers, so the
 * group is reminded every 4 h while it stays open:
 * `🔒 <key> continua parada esperando resposta: "<pergunta curta>" — responda citando a mensagem da pergunta.`
 *
 * ### No column for "last reminded" — the transcript already says it
 * The reminder is a SYSTEM line that CITES the message that asked (`quotedEntryId = askEntryId`) and goes out as a
 * WhatsApp reply to it. So "when was it last reminded" is the newest SYSTEM line citing that message
 * (`ThreadRepository.lastSystemEntryCiting`, bounded by the raise so it rides the thread/at index), and the clock
 * is: due when `now − (last reminder ?? raise) ≥ 4 h`. Nothing else cites an open decision's message, and the
 * read runs OUTSIDE any write transaction. A restart forgets nothing; a daemon that was off reminds ONCE when it
 * comes back (the next one 4 h after that), never a burst.
 *
 * ### What waits
 * A channel not connected (the reminder could not reach the group — it goes out on the first tick after), a task
 * no longer open (completed or archived — `OpenIssuesReader`, the seam the resume reads), a conversation deleted. An answered decision is no longer open, so it is never reminded.
 */
@injectable()
export class RemindBlockedDecisions extends Handler<typeof RemindBlockedDecisionsInputSchema, typeof RemindBlockedDecisionsOutputSchema> {
	readonly name = 'remind_blocked_decisions' as const
	readonly inputSchema = RemindBlockedDecisionsInputSchema
	readonly outputSchema = RemindBlockedDecisionsOutputSchema

	/** The cadence, on the job it governs (T1.4). */
	static readonly repeat = { every: REMIND_BLOCKED_DECISIONS_INTERVAL_MS }

	constructor(
		private readonly threads: ThreadRepository,
		private readonly openIssues: OpenIssuesReader,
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
		const remindedStopIds: string[] = []
		for (const stop of await this.threads.openDecisions()) {
			const outcome = await tryCatchAsync(() => this.remind(stop, now))
			if (outcome.success && outcome.data) remindedStopIds.push(stop.stopId)
			if (!outcome.success) {
				this.logging.info({ content: { message: 'blocked ask not reminded', stopId: stop.stopId, reason: outcome.error.message } })
			}
		}
		return { remindedStopIds }
	}

	private async remind(due: Stop, now: Date): Promise<boolean> {
		if (!due.issueId || !due.askEntryId || !due.ask) return false
		const last = await this.threads.lastSystemEntryCiting(due.threadId, due.askEntryId, due.raisedAt)
		if (now.getTime() - (last ?? due.raisedAt).getTime() < BLOCKED_REMINDER_EVERY_MS) return false

		const thread = await this.threads.findById(due.threadId)
		// The task must still be OPEN (not completed, not archived) — the same seam the resume reads, so a decision
		// left open on a finished task is never reminded.
		const issue = (await this.openIssues.openIssues(due.threadId)).find(open => open.issueId === due.issueId)
		if (!thread || thread.deletedAt || !issue) return false
		if (!(await this.connectivity.isConnected(thread.channelId))) return false

		const identity = thread.language ? undefined : await tryCatchAsync(() => this.session.identity())
		const language = resolveThreadLanguage(thread.language, identity?.success ? identity.data?.user.language : undefined)
		const questionMessageId = await this.consumed.findPlatformId(due.askEntryId)
		const question = due.ask.question
		const askEntryId = due.askEntryId

		return this.withTransaction(undefined, async tx => {
			// Re-read in the write transaction: an answer that landed since the sweep read it ends the reminders.
			const stop = await this.threads.findStop(due.stopId, tx)
			const current = await this.threads.findById(due.threadId, tx)
			if (!stop || stop.resolvedAt || !current) return false

			const reminder = current.recordEntry({
				kind: TranscriptKind.SYSTEM,
				text: THREAD_MESSAGES.askReminder(language, { key: issue.key, question }),
				issueId: issue.issueId,
				// THE LINK to the ask — what `lastSystemEntryCiting` reads back as "reminded at".
				quotedEntry: { entryId: askEntryId, threadId: current.id.value },
				at: now,
			})
			await this.threads.save(current, tx)
			await this.commands.enqueueCommand<DeliverChannelMessage>(
				'deliver_channel_message',
				{
					ownerId: current.ownerId,
					channelId: current.channelId,
					contactExternalId: current.contactRef.externalId,
					text: reminder.text,
					author: MessageAuthor.SYSTEM,
					quotedMessageId: questionMessageId,
					replyEntryId: reminder.entryId,
					replyThreadId: current.id.value,
					reactionsEnabled: current.reactionsEnabled,
				},
				{ jobId: reminder.entryId },
				tx,
			)
			return true
		})
	}
}
