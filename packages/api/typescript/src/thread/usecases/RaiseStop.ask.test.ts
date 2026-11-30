import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { and, eq } from 'drizzle-orm'
import { uuidv7 } from 'uuidv7'
import { Id, LibSqlDatabaseDriver } from '@codm/core-typescript'
import { scheduledCommands } from '@codm/contracts/db'
import { AskAnswerKind, Language, MessageAuthor, StopKind } from '@codm/contracts-typescript/wire/enums'
import { TestBed, givenIssue, givenThread } from '@test/support'
import { CloudSession, MockCloudSession, MOCK_CLOUD_SESSION_ID, MOCK_CLOUD_USER_ID } from '@shared/services/CloudSession'
import { ThreadRepository } from '../repositories/ThreadRepository'
import { StopAsk } from '../objects/StopAsk'
import type { Thread } from '../entities/Thread'
import { DeliverChannelMessage, type DeliverChannelMessageInputSchema } from './DeliverChannelMessage'
import { RaiseStop } from './RaiseStop'
import type Z from 'zod'

/**
 * 0.13.6 — perguntas com recomendada e "Outro" (`.specs/2026-11-30-perguntas-com-recomendada-design.md`).
 *
 * An issue's ask is put to the group in ONE message, in the spec's literal format (compared here verbatim),
 * numbered only when the issue has more than one open ask; the stop records its number (`seq`) and the entry
 * that carried it (`askEntryId`); and a question's clock starts when the gateway ACCEPTS that message.
 */
describe('RaiseStop — the ask of an issue, in the group', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: 'integration-tenant' })
	})
	beforeEach(async () => {
		await testBed.reset()
	})
	afterAll(async () => {
		await testBed.destroy()
	})

	const QUESTION = 'A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?'
	const LABELS = ['Publicar agora', 'Esperar o fim do dia']

	async function raise(thread: Thread, issueId: string, ask: StopAsk, deadlineMinutes?: number) {
		const stopId = uuidv7()
		await testBed.resolve(RaiseStop).execute({
			stopId,
			threadId: thread.id.value,
			issueId,
			kind: ask.kind,
			detail: ask.question,
			ask: ask.toAsk(),
			deadlineMinutes,
		})
		const stop = await testBed.resolve(ThreadRepository).findStop(stopId)
		if (!stop) throw new Error('the stop was not recorded')
		const entry = stop.askEntryId ? await testBed.resolve(ThreadRepository).findEntry(stop.askEntryId) : undefined
		return { stop, entry }
	}

	it('a question with a recommendation — the spec message, verbatim', async () => {
		const { thread, issueId } = await givenIssueInGroup(testBed, Language.PT_BR)

		const { stop, entry } = await raise(thread, issueId, StopAsk.withOptions({ question: QUESTION, labels: LABELS, recommended: 'A' }))

		expect(entry?.text).toBe(
			[
				'❓ video-na-landing-19 precisa de uma resposta',
				'',
				'A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?',
				'',
				'A) Publicar agora ⭐',
				'',
				'B) Esperar o fim do dia',
				'',
				'Sem resposta em 2 h, sigo com A.',
				'',
				'Responda citando esta mensagem: A, B — ou escreva outra resposta.',
			].join('\n'),
		)
		expect(stop.kind).toBe(StopKind.QUESTION_ASKED)
		expect(stop.seq).toBe(1)
		expect(stop.ask?.options).toEqual([
			{ id: 'A', label: 'Publicar agora' },
			{ id: 'B', label: 'Esperar o fim do dia' },
		])
		expect(stop.ask?.default).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'A' })
		expect(stop.ask?.effects).toEqual([])
		// The clock does not run before the group received the question.
		expect(stop.dueAt).toBeUndefined()
		expect(stop.askEntryId).toBe(entry?.entryId)
	})

	it('without a recommendation it is a decision — no ⭐, no deadline, 🔒 until someone answers', async () => {
		const { thread, issueId } = await givenIssueInGroup(testBed, Language.PT_BR)

		const { stop, entry } = await raise(thread, issueId, StopAsk.withOptions({ question: QUESTION, labels: LABELS }))

		expect(entry?.text).toBe(
			[
				'❓ video-na-landing-19 precisa de uma resposta',
				'',
				QUESTION,
				'',
				'A) Publicar agora',
				'',
				'B) Esperar o fim do dia',
				'',
				'🔒 Parada até alguém responder.',
				'',
				'Responda citando esta mensagem: A, B — ou escreva outra resposta.',
			].join('\n'),
		)
		expect(stop.kind).toBe(StopKind.DECISION_REQUESTED)
		expect(stop.ask?.default).toBeUndefined()
		// A decision carries no deadline at all — the delivery command starts no clock.
		expect((await deliveryOf(testBed, entry?.entryId)).askDeadlineMinutes).toBeUndefined()
	})

	it('a second open ask of the same issue is numbered — `2.` before the question and `2A, 2B` to answer', async () => {
		const { thread, issueId } = await givenIssueInGroup(testBed, Language.PT_BR)

		const first = await raise(thread, issueId, StopAsk.withOptions({ question: QUESTION, labels: LABELS, recommended: 'A' }))
		const second = await raise(
			thread,
			issueId,
			StopAsk.withOptions({
				question: 'Mando o link para o cliente?',
				labels: ['Mandar', 'Segurar', 'Perguntar ao Gabriel'],
				recommended: 'C',
			}),
			90,
		)

		// The first went out alone, so it read plain; the number is the issue's, never reused.
		expect(first.stop.seq).toBe(1)
		expect(first.entry?.text.startsWith('❓ video-na-landing-19 precisa de uma resposta\n\nA prévia')).toBe(true)
		expect(second.stop.seq).toBe(2)
		expect(second.entry?.text).toBe(
			[
				'❓ video-na-landing-19 precisa de uma resposta',
				'',
				'2. Mando o link para o cliente?',
				'',
				'A) Mandar',
				'',
				'B) Segurar',
				'',
				'C) Perguntar ao Gabriel ⭐',
				'',
				'Sem resposta em 1 h 30 min, sigo com C.',
				'',
				'Responda citando esta mensagem: 2A, 2B, 2C — ou escreva outra resposta.',
			].join('\n'),
		)
	})

	it('speaks the conversation language', async () => {
		const { thread, issueId } = await givenIssueInGroup(testBed, Language.EN_US)

		const { entry } = await raise(
			thread,
			issueId,
			StopAsk.withOptions({ question: 'Ship now?', labels: ['Yes', 'No'], recommended: 'B' }),
			15,
		)

		expect(entry?.text).toBe(
			[
				'❓ video-na-landing-19 needs an answer',
				'',
				'Ship now?',
				'',
				'A) Yes',
				'',
				'B) No ⭐',
				'',
				"Without an answer in 15 min, I'll go with B.",
				'',
				'Reply quoting this message: A, B — or write another answer.',
			].join('\n'),
		)
	})

	it('THE CLOCK starts when the gateway accepts the message — and a redelivery never pushes it', async () => {
		const { thread, issueId } = await givenIssueInGroup(testBed, Language.PT_BR)
		const { stop, entry } = await raise(thread, issueId, StopAsk.withOptions({ question: QUESTION, labels: LABELS, recommended: 'A' }))

		const delivery = await deliveryOf(testBed, entry?.entryId)
		expect(delivery.askDeadlineMinutes).toBe(120)
		expect(delivery.author).toBe(MessageAuthor.SYSTEM)
		expect(delivery.replyEntryId).toBe(stop.askEntryId)

		const before = Date.now()
		await testBed.resolve(DeliverChannelMessage).execute(delivery)
		const after = Date.now()

		const due = (await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.dueAt
		expect(due).toBeDefined()
		expect(due!.getTime()).toBeGreaterThanOrEqual(before + 120 * 60_000)
		expect(due!.getTime()).toBeLessThanOrEqual(after + 120 * 60_000)

		// The retry of a delivery (a failed commit after the send) delivers again — the deadline stays.
		await testBed.resolve(DeliverChannelMessage).execute(delivery)
		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.dueAt?.getTime()).toBe(due!.getTime())
	})

	it('a question without options is exactly the old question — HUMAN_REQUESTED, no ask, nothing sent', async () => {
		const { thread, issueId } = await givenIssueInGroup(testBed, Language.PT_BR)
		const stopId = uuidv7()

		await testBed.resolve(RaiseStop).execute({
			stopId,
			threadId: thread.id.value,
			issueId,
			kind: StopKind.HUMAN_REQUESTED,
			title: 'Qual o prazo?',
			detail: 'Qual o prazo?',
		})

		const stop = await testBed.resolve(ThreadRepository).findStop(stopId)
		expect(stop?.kind).toBe(StopKind.HUMAN_REQUESTED)
		expect(stop?.ask).toBeUndefined()
		expect(stop?.seq).toBeUndefined()
		expect(stop?.askEntryId).toBeUndefined()
		expect(await testBed.probe().count('scheduledCommands', { name: 'deliver_channel_message' })).toBe(0)
	})

	it('FALSEADOR — an ask kind raised without its ask is refused by the aggregate', async () => {
		const { thread, issueId } = await givenIssueInGroup(testBed, Language.PT_BR)

		await expect(
			testBed.resolve(RaiseStop).execute({
				stopId: uuidv7(),
				threadId: thread.id.value,
				issueId,
				kind: StopKind.QUESTION_ASKED,
				detail: QUESTION,
			}),
		).rejects.toMatchObject({ name: 'INVALID_REQUEST' })
	})
})

type DeliveryInput = Z.input<typeof DeliverChannelMessageInputSchema>

/** The `deliver_channel_message` command queued for a transcript entry — its job id is the entry id. */
async function deliveryOf(testBed: TestBed, entryId: string | undefined): Promise<DeliveryInput> {
	if (!entryId) throw new Error('no ask entry')
	const db = testBed.resolve(LibSqlDatabaseDriver).db
	const [row] = await db
		.select()
		.from(scheduledCommands)
		.where(and(eq(scheduledCommands.name, 'deliver_channel_message'), eq(scheduledCommands.id, entryId)))
	if (!row) throw new Error(`no delivery queued for ${entryId}`)
	return row.input as DeliveryInput
}

/**
 * A group thread with one issue keyed like the spec's example, the session identity in `language` — the
 * source `RaiseStop` reads the owner's language from when the conversation declares none.
 */
async function givenIssueInGroup(testBed: TestBed, language: Language): Promise<{ thread: Thread; issueId: string }> {
	const ownerId = Id.value()
	const cloud = new MockCloudSession()
	cloud.setIdentity({
		user: { id: MOCK_CLOUD_USER_ID, email: 'operator@example.test', name: 'Test Operator', emailVerified: true, language },
		session: { id: MOCK_CLOUD_SESSION_ID, userId: MOCK_CLOUD_USER_ID, expiresAt: new Date('2999-12-31T00:00:00.000Z'), ownerId },
	})
	testBed.override(CloudSession, cloud)

	const thread = await givenThread(testBed, { ownerId })
	const issue = await givenIssue(testBed, { ownerId, threadId: thread.id.value, key: 'video-na-landing-19' })
	return { thread, issueId: issue.id.value }
}
