import { Repository } from '@codm/core-typescript'
import type { Transaction } from '@codm/core-typescript'
import { Thread, type Stop, type TranscriptEntry } from '../../entities/Thread'

/**
 * The persistence boundary of the `Thread` AGGREGATE — the thread row plus the transcript entries and
 * the stops the aggregate accumulated (B4, decisions 1 and 4).
 *
 * ### Why the child reads live here and not in a second repository
 * `TranscriptRepository` is gone: it was a child-table repository with no entity behind it, which is
 * the pattern the new template rule forbids. What survives of it are READS, and a read of the
 * aggregate's own rows is this repository's surface — the same way `findByChannelContact` is. Adding a
 * `TranscriptReader` seam instead would recreate the thing being deleted under a new name, and in
 * `mock` mode it would need a store shared with `MockThreadRepository` to be usable at all.
 *
 * ### `findById` does NOT hydrate the transcript or the stops
 * Loading a thread stays exactly one row, forever. A conversation has no bound, so an aggregate that
 * loaded its own history would make every pause/resume/steer proportional to how long the thread has
 * been alive. The write side needs no history to be correct: `recordEntry` validates a citation against
 * a reference the caller resolved, and `resolveStop` against a stop the caller loaded — never against a
 * loaded collection.
 *
 * ### These reads SEE SOFT-DELETED THREADS, deliberately (thread-deletion spec, AC-3 whitelist)
 * `deleted_at IS NULL` belongs to the console's reads, not to this repository — and the difference is
 * not stylistic. This is the WRITE side, and both directions of the soft delete need the row: without
 * it `Thread.delete()` cannot refuse a second call (it would degrade to THREAD_NOT_FOUND, which says
 * the wrong thing), and `AttachThread` cannot find the row to `revive()` — it would try to insert and
 * hit `threads_owner_channel_contact_unq` instead, which is the failure decision 4 exists to avoid.
 *
 * The consequence is that every CALLER of `findById` / `findByChannelContact` owns the question "may a
 * deleted thread do this?" explicitly. Today that is: `DeleteThread` (must see it — refuses),
 * `AttachThread` (must see it — revives), `ConsumeInboundMessage` and `IngestChannelMessage` (must see
 * it — drop the message, decision 3), and the control-plane use cases, which are unreachable for an
 * apagada thread because the console cannot route to a chat that answers THREAD_NOT_FOUND.
 *
 * ### `save` is atomic only with a transaction
 * The pending entries and stops are written on the SAME `dbc` as the thread row, so passing `tx` is what
 * makes thread+children atomic — identical to how the entity row and its domain-event row are atomic
 * only because the use case wraps both in `withTransaction`. Every production writer passes it.
 */
export abstract class ThreadRepository extends Repository<Thread> {
	abstract findById(id: string, tx?: Transaction): Promise<Thread | undefined>
	// Attach dedupe + inbound routing: one thread per (channel, contact) per owner.
	abstract findByChannelContact(channelId: string, contactExternalId: string, tx?: Transaction): Promise<Thread | undefined>
	abstract listByOwner(ownerId: string, tx?: Transaction): Promise<Thread[]>

	// ── Child reads: the transcript rows this aggregate owns ──────────────────────────────────────

	/** Rolling context buffer: the most recent N entries of a thread, CHRONOLOGICAL (oldest first). */
	abstract recentEntries(threadId: string, limit: number, tx?: Transaction): Promise<TranscriptEntry[]>
	/** The whole conversation, chronological. Test/flow surface; the UI reads Drizzle directly (BFF). */
	abstract listEntries(threadId: string, tx?: Transaction): Promise<TranscriptEntry[]>
	/**
	 * One entry by id — how a caller RESOLVES a citation before handing it to `recordEntry`. Returns the
	 * record with its `threadId`, which is the proof of membership the aggregate checks.
	 */
	abstract findEntry(entryId: string, tx?: Transaction): Promise<TranscriptEntry | undefined>

	// ── Child reads: the stops this aggregate owns ─────────────────────────────────────────────────

	/** One stop by id — how a caller loads what it will hand to `Thread.resolveStop`. */
	abstract findStop(stopId: string, tx?: Transaction): Promise<Stop | undefined>
	/** Unresolved stops on a thread — WITH and WITHOUT an issue (that is the point of decision 4). */
	abstract openStops(threadId: string, tx?: Transaction): Promise<Stop[]>
	/** Unresolved stops of one issue. Survives for the issue-detail read and the lifecycle tests. */
	abstract openStopsByIssue(issueId: string, tx?: Transaction): Promise<Stop[]>

	// ── The asks (0.13.6, perguntas com recomendada — ported from main's fase 3) ────────────────────

	/**
	 * The number the next ask of this issue gets — `max(seq) + 1` over ALL its stops (open or answered), so a
	 * number is never reused within an issue. Read inside the raising transaction; the unique index
	 * `stops_issue_seq_unq` refuses the race.
	 */
	abstract nextAskSeq(issueId: string, tx?: Transaction): Promise<number>
	/**
	 * THE CLOCK OF A QUESTION STARTS HERE: the gateway accepted the message `entryId` (the transcript entry that
	 * put a question to the group). Every still-open `QUESTION_ASKED` stop that points at it (`askEntryId`)
	 * and has no deadline yet gets `dueAt = deliveredAt + deadlineMinutes`. Conditional on `due_at IS NULL`: a
	 * redelivery never pushes a deadline. Returns the ids of the stops whose clock started.
	 */
	abstract markAskDelivered(entryId: string, deliveredAt: Date, deadlineMinutes: number, tx?: Transaction): Promise<string[]>
	/**
	 * The questions whose deadline passed and nobody answered (slice A2) — open `QUESTION_ASKED` stops with
	 * `dueAt <= now`, oldest deadline first. The sweep of `ApplyDueQuestionDefaults`; `stops_due_at_idx` serves it.
	 */
	abstract findDueAsks(now: Date, tx?: Transaction): Promise<Stop[]>
	/**
	 * Every open `DECISION_REQUESTED` stop, across conversations (slice A2) — the 🔒 blocked asks the reminder
	 * sweep (`RemindBlockedDecisions`) looks at. Oldest raise first.
	 */
	abstract openDecisions(tx?: Transaction): Promise<Stop[]>
	/**
	 * When this system last wrote a SYSTEM line CITING `quotedEntryId` in this conversation, at or after `since` —
	 * the reminder of a blocked ask cites the message that asked it, so this is "when was it last reminded"
	 * without a column of its own. Bounded by `since` (the ask's raise) so it rides `transcript_entries_thread_at_idx`.
	 */
	abstract lastSystemEntryCiting(threadId: string, quotedEntryId: string, since: Date, tx?: Transaction): Promise<Date | undefined>
}
