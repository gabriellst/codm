// Stop given helper — raises a Stop through the THREAD AGGREGATE + its repository (never the RaiseStop
// use case), so a test about resolution/panels never depends on the raise pipeline being correct.
//
// Since B4 the Stop is a child of `Thread` (spec decision 4), so the helper needs a thread: it nests
// `givenThread` when the caller passes none, which is the documented shape for exactly this.
import type { TestBedLike } from './types'
import { StopKind, TranscriptKind } from '@codm/contracts-typescript/wire/enums'
import { ThreadRepository } from '@thread/repositories/ThreadRepository'
import type { StopAsk } from '@thread/objects/StopAsk'
import type { Stop } from '@thread/entities/Thread'
import { givenThread } from './threads'

type StopOverrides = Partial<{
	stopId: string
	ownerId: string
	/** Left undefined on purpose by the tests that exercise a THREAD-LEVEL stop (B4, US-5). */
	issueId: string
	threadId: string
	kind: StopKind
	title: string
	detail: string
	/**
	 * An ASK (0.13.6): the stop is raised as the ask's kind, with the SYSTEM entry that put it to the group as
	 * its `askEntryId` (text = the question) and the task's next number as its `seq` — the shape `RaiseStop`
	 * leaves, without its message format or its delivery. `kind` is ignored when this is set.
	 */
	ask: StopAsk
}>

export async function givenStop(testBed: TestBedLike, overrides: StopOverrides = {}): Promise<Stop> {
	const repo = testBed.resolve(ThreadRepository)
	const ownerId = overrides.ownerId ?? testBed.ownerId
	const thread = overrides.threadId ? (await repo.findById(overrides.threadId))! : await givenThread(testBed, { ownerId })

	const base = {
		stopId: overrides.stopId,
		issueId: overrides.issueId,
		title: overrides.title ?? 'The agent needs you',
		detail: overrides.detail ?? '',
	}
	const ask = overrides.ask
	const stop = ask
		? thread.raiseStop({
				...base,
				ask,
				seq: overrides.issueId ? await repo.nextAskSeq(overrides.issueId) : undefined,
				askEntryId: thread.recordEntry({ kind: TranscriptKind.SYSTEM, text: ask.question, issueId: overrides.issueId }).entryId,
			})
		: thread.raiseStop({ ...base, kind: overrides.kind ?? StopKind.HUMAN_REQUESTED })
	await repo.save(thread)
	return stop
}
