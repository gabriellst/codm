import { injectable } from 'tsyringe-neo'
import { EventHandler } from '@codm/core-typescript'
import { MailboxItemKind, MailboxTargetKind, StopResolution } from '@codm/contracts-typescript/wire/enums'
import type { StopAnswer, StopAsk } from '@shared/objects'
import { answerLineOf } from '../utils/askView'
import { MailboxRepository } from '@agent/repositories/MailboxRepository'
import { ThreadRepository } from '../repositories/ThreadRepository'
import { OpenIssuesReader } from '../services/OpenIssuesReader'
import { OPERATOR_PARTICIPANT_ID, type Stop, type Thread } from '../entities/Thread'
import { ThreadStopResolvedEvent } from '../events/ThreadStopResolvedEvent'

/**
 * Whether a resolution's resume is queued EVEN WHEN the issue already has work pending (fase 3 of main, ported
 * in 0.13.6 slice A2). Total over `StopResolution`. An answer to an ask — a person's, or the recommended option
 * the deadline applied — carries the one thing the session is waiting for: swallowed because another message
 * was in the queue, the issue would go on without it. The dedup key is the stop, so it is still queued once.
 * The older resolutions keep riding a turn already coming (`hasPending`).
 */
const RESUMES_EVEN_WITH_PENDING: Readonly<Record<StopResolution, boolean>> = {
	[StopResolution.RETRY]: false,
	[StopResolution.REVIEW_AND_SEND]: false,
	[StopResolution.APPROVE]: false,
	[StopResolution.DENY]: false,
	[StopResolution.TAKE_OVER]: false,
	[StopResolution.ANSWER]: true,
	[StopResolution.DEFAULT_APPLIED]: true,
	[StopResolution.AUTO_RETRY]: false,
}

/** What the resumed turn is told — the stop, how it was resolved, and the roster name of who answered. */
interface ResumeContext {
	stop: Stop
	resolution: StopResolution
	answeredBy?: string
}

/** The question the stop put, as the agent wrote it. */
function questionOf(stop: Stop): string {
	return stop.ask?.question.trim() || stop.detail.trim() || stop.title.trim()
}

/** An answer as the agent reads it — `A) Publicar agora` for an option (as the group saw it), the text otherwise. */
function answerLine(ask: StopAsk | undefined, answer: StopAnswer | undefined): string {
	return answer ? answerLineOf(ask, answer) : '(nenhuma resposta registrada)'
}

/** The resolutions that existed before the asks: which question was answered, and which answer was chosen. */
const resolvedText = ({ stop, resolution }: ResumeContext): string => {
	const question = stop.detail.trim() || stop.title.trim()
	return [
		`The operator resolved the stop that halted you — they answered ${resolution}.`,
		...(question ? [`What you had asked: ${question}`] : []),
		'Continue this issue from where you stopped.',
	].join('\n')
}

/** What the resumed turn is told, by resolution — total over `StopResolution`. */
const RESUME_TEXT: Readonly<Record<StopResolution, (context: ResumeContext) => string>> = {
	[StopResolution.RETRY]: resolvedText,
	[StopResolution.REVIEW_AND_SEND]: resolvedText,
	[StopResolution.APPROVE]: resolvedText,
	[StopResolution.DENY]: resolvedText,
	[StopResolution.TAKE_OVER]: resolvedText,
	// A person answered the ask: the question and the answer itself — an option as the group read it, or their
	// own words ("Outro") — and who gave it.
	[StopResolution.ANSWER]: ({ stop, answeredBy }) =>
		[
			`Resposta à pergunta "${questionOf(stop)}": ${answerLine(stop.ask, stop.answer)}${answeredBy ? ` (respondido por ${answeredBy})` : ''}`,
			'Continue esta tarefa com essa resposta.',
		].join('\n'),
	// Nobody answered by the deadline: the issue goes on with the option it recommended.
	[StopResolution.DEFAULT_APPLIED]: ({ stop }) =>
		[
			`Ninguém respondeu à pergunta "${questionOf(stop)}" no prazo — siga com a recomendada: ${answerLine(stop.ask, stop.answer)}`,
			'Continue esta tarefa de onde parou.',
		].join('\n'),
	// The supervisor's retry is not on this line; never resolved here.
	[StopResolution.AUTO_RETRY]: resolvedText,
}

/**
 * "Resolvi" has to mean "the agent went back to work" (spec 2026-07-31, decision 2).
 *
 * `thread.stop_resolved` had exactly ONE subscriber — `PublishThreadIntegrationEvents`, which only
 * republishes it. Nothing rescheduled anything, so the console button made the Needs-you card vanish
 * and the issue sat there forever: the UI promised a continuity the backend did not implement. This is
 * the missing subscriber.
 *
 * ### Why here, and why it enqueues instead of calling a use case
 * The fact belongs to `thread` (the Stop is a child of the `Thread` aggregate since B4), so its
 * internal handler lives in `thread`. Writing into the agent mailbox from here is the shape
 * `SteerThread` already uses for the same reason: the mailbox is a QUEUE, not another context's
 * write model, and the dispatcher's per-target lease — not this handler — decides when the turn runs.
 *
 * ### No new `MailboxItemKind` (decision 4)
 * `STEER` already means "a turn on an issue whose prompt is this item's text"
 * (`LibSqlMailboxDispatcher.runIssueWork`), and a resume is exactly that. A `RESUME` kind would be a
 * second name for one behaviour, and the dispatcher would need a branch to treat them identically.
 *
 * ### The three cases that queue NOTHING
 *  - `TAKE_OVER` — by definition the work moved to the human (decision 2, US-2). Rescheduling the
 *    agent here would put it back on a thread the resolution just paused.
 *  - a THREAD-LEVEL stop (no `issueId`) — the orchestrator's needs-approval, raised before any issue
 *    exists. There is no issue to put back to work.
 *  - an issue that is no longer open — completed or archived while the card sat on screen. Read
 *    through the thread's OWN open-issue seam, the same one `SteerIssueTurnController` gates on, so
 *    "is it still ours to schedule" and "what is its key/title" are one question and one query.
 */
@injectable()
export class ResumeIssueOnStopResolved extends EventHandler<typeof ThreadStopResolvedEvent> {
	readonly event = ThreadStopResolvedEvent

	constructor(
		private readonly threads: ThreadRepository,
		private readonly openIssues: OpenIssuesReader,
		private readonly mailbox: MailboxRepository,
	) {
		super()
	}

	async handle(event: this['input']): Promise<void> {
		const { stopId, issueId, threadId, resolution, posture } = event.payload
		if (resolution === StopResolution.TAKE_OVER || !issueId) return

		const open = await this.openIssues.openIssues(threadId)
		const issue = open.find(candidate => candidate.issueId === issueId)
		if (!issue) return

		// The stop is loaded for its OWNER and for what the agent had asked. A resolution whose stop
		// cannot be read is not a resume we can compose honestly, so it is not one we schedule.
		const stop = await this.threads.findStop(stopId)
		if (!stop) return

		// ONE TURN PER ISSUE, whichever path got here first. The mailbox already answers "is a turn
		// coming for this target" and the dispatcher already serializes per target — so when the
		// orchestrator has already steered this issue (decision 1's path, carrying the operator's own
		// words) the console's resolution rides that turn instead of scheduling a second one.
		// An ANSWER to an ask is the exception (`RESUMES_EVEN_WITH_PENDING`): it carries what the session waits for.
		if (!RESUMES_EVEN_WITH_PENDING[resolution] && (await this.mailbox.hasPending(MailboxTargetKind.ISSUE, issueId))) return

		const thread = stop.answeredBy ? await this.threads.findById(threadId) : undefined
		const text = RESUME_TEXT[resolution]({ stop, resolution, answeredBy: answererName(thread, stop.answeredBy) })

		await this.mailbox.enqueue({
			ownerId: stop.ownerId,
			targetKind: MailboxTargetKind.ISSUE,
			targetId: issueId,
			kind: MailboxItemKind.STEER,
			// The posture the FACT carries (Decision 7): the resolver's, reduced by the resolution — an APPROVE
			// from someone who may elevate resumes in BYPASS, a DENY always in AUTO.
			posture,
			payload: { issueId, threadId, key: issue.key, title: issue.title, text },
			// THE KEY IS THE STOP, and the choice is the same one `IngestChannelMessage` makes when it
			// keys on the ENTRY: the dedup key is the unique CAUSE of the work, never the target of it.
			// A stop is resolved once, so the at-least-once outbox redelivering this fact re-inserts,
			// conflicts on the unique index and schedules nothing. Keying on the ISSUE instead would be
			// once-per-lifetime — the row survives consumption, so the issue's SECOND stop would silently
			// never resume.
			dedupKey: `resume:${stopId}`,
		})
	}
}

/**
 * The roster name of who answered — never a raw address: `undefined` when the roster has no name, or when the
 * name it keeps IS the address (the group snapshot stores a member with no contact-book name under its own id).
 */
function answererName(thread: Thread | undefined, participantId: string | undefined): string | undefined {
	const name = participantId ? thread?.rosterNameOf(participantId) : undefined
	return name === participantId && participantId !== OPERATOR_PARTICIPANT_ID ? undefined : name
}
