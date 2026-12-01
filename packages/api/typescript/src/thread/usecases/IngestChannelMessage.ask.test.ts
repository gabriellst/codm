import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { scheduledCommands } from '@codm/contracts/db'
import { CommandQueue, LibSqlCommandQueue, LibSqlDatabaseDriver, MockLoggingService, OutboxDispatcher } from '@codm/core-typescript'
import { AskAnswerKind, Language, MailboxTargetKind, StopResolution, TranscriptKind } from '@codm/contracts-typescript/wire/enums'
import { TestBed, givenIssue, givenStop, givenThread, GIVEN_MENTION_TAG } from '@test/support'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { MailboxRepository } from '@agent/repositories/MailboxRepository'
import { ThreadRepository } from '../repositories/ThreadRepository'
import { ResumeIssueOnStopResolved } from '../handlers/ResumeIssueOnStopResolved'
import { StopAsk } from '../objects/StopAsk'
import type { Thread } from '../entities/Thread'
import { IngestChannelMessage } from './IngestChannelMessage'

const ANA = '5500000000002@s.whatsapp.net'
const QUESTION = 'A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?'
const LABELS = ['Publicar agora', 'Esperar o fim do dia']

/**
 * 0.13.6 slice A2 — answering a task's question IN THE GROUP (rule 5 of the spec).
 *
 * What is measured: a reply QUOTING the question answers it — `A` as the option, anything else as "Outro" —
 * even without the `@` mention in a gated group; unquoted, only `1A` / `1: texto` answer, and only when ONE task
 * has open questions. The answer is CLAIMED: the stop is answered, the task resumes, the group gets the one
 * literal confirmation, and no orchestrator turn is queued. Everything else — "1A" with two tasks asking, a plain
 * "bom dia" — is ordinary conversation, untouched.
 *
 * Falsifiers: drop the answer branch from `IngestChannelMessage` and the quoted `A` becomes a steer of the task;
 * apply the mention gate to the quoted path and the un-tagged quote stays unanswered; count asks instead of
 * TASKS and the two-task "1A" answers the wrong question.
 */
describe('a group reply answers a task question', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer
	let queue: LibSqlCommandQueue
	let driver: LibSqlDatabaseDriver

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: MOCK_CLOUD_OWNER_ID })
	})
	beforeEach(async () => {
		await testBed.reset()
		testBed.spy.register(testBed.resolve(ResumeIssueOnStopResolved))
		driver = testBed.resolve(LibSqlDatabaseDriver)
		// Our own queue, never polled: the delivery rows stay in the table for the assertion to read.
		queue = new LibSqlCommandQueue(driver, new MockLoggingService())
		testBed.override(CommandQueue, queue)
		queue.stopPolling()
	})
	afterEach(async () => {
		await queue.close()
	})
	afterAll(async () => {
		await testBed.destroy()
	})

	/** The texts sent to the group, with the platform message each one replies to. */
	const sent = async () =>
		(await driver.db.select().from(scheduledCommands))
			.filter(row => row.name === 'deliver_channel_message')
			.map(row => row.input as { text: string; quotedMessageId?: string })

	const ingest = (thread: Thread, text: string, quotedEntryId?: string, sender = ANA) =>
		testBed.resolve(IngestChannelMessage).execute({
			threadId: thread.id.value,
			senderExternalId: sender,
			text,
			quotedEntryId,
			receivedAt: new Date(),
			platformMessageId: 'wamid-answer',
		})

	/** Every turn queued for the conversation itself (the orchestrator) — an answer must queue none. */
	const threadTurns = async () => {
		const mailbox = testBed.resolve(MailboxRepository)
		const turns = []
		for (;;) {
			const item = await mailbox.claimNext('ask-test', 60_000, [MailboxTargetKind.THREAD])
			if (!item) return turns
			turns.push(item)
			await mailbox.complete(item.id)
		}
	}

	async function scene(tasks: string[] = ['video-na-landing-19']) {
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID })
		thread.configureLanguage(Language.PT_BR)
		await testBed.resolve(ThreadRepository).save(thread)
		const asked = []
		for (const key of tasks) {
			const issue = await givenIssue(testBed, { threadId: thread.id.value, key })
			const stop = await givenStop(testBed, {
				threadId: thread.id.value,
				issueId: issue.id.value,
				ask: StopAsk.withOptions({ question: QUESTION, labels: LABELS, recommended: 'A' }),
			})
			asked.push({ issue, stop })
		}
		const [first] = asked
		if (!first) throw new Error('no task')
		return { thread, ...first, asked }
	}

	it('quoting the question with "A" — WITHOUT the @ mention — answers it, resumes the task, confirms, queues no turn', async () => {
		const { thread, issue, stop } = await scene()
		const quoted = stop.askEntryId

		const out = await ingest(thread, 'A', quoted)

		const answered = await testBed.resolve(ThreadRepository).findStop(stop.stopId)
		expect(answered?.resolution).toBe(StopResolution.ANSWER)
		expect(answered?.answer).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'A' })
		expect(answered?.answeredBy).toBe(ANA)
		expect(out.invocable).toBe(false)
		// The person's line is on the task, citing the question.
		const entry = await testBed.resolve(ThreadRepository).findEntry(out.entryId)
		expect(entry).toEqual(expect.objectContaining({ kind: TranscriptKind.CONTACT, issueId: issue.id.value, quotedEntryId: quoted }))
		// ONE confirmation, literal, replying to the person's message.
		expect(await sent()).toEqual([
			expect.objectContaining({
				text: '✅ Anotado para video-na-landing-19: A) Publicar agora — seguindo.',
				quotedMessageId: 'wamid-answer',
			}),
		])
		// Claimed: no orchestrator turn, no steer — the task hears it through the resume.
		expect(await threadTurns()).toHaveLength(0)
		await testBed.resolve(OutboxDispatcher).flush()
		const resume = await testBed.resolve(MailboxRepository).claimNext('ask-test', 60_000, [MailboxTargetKind.ISSUE])
		expect(resume?.targetId).toBe(issue.id.value)
		expect((resume?.payload as { text?: string } | undefined)?.text).toContain('A) Publicar agora')
	})

	it('quoting the question with free text — "Outro"', async () => {
		const { thread, stop } = await scene()

		await ingest(thread, 'Publica só amanhã cedo, depois da reunião', stop.askEntryId)

		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.answer).toEqual({
			kind: AskAnswerKind.TEXT,
			text: 'Publica só amanhã cedo, depois da reunião',
		})
		expect((await sent()).map(row => row.text)).toEqual([
			'✅ Anotado para video-na-landing-19: Publica só amanhã cedo, depois da reunião — seguindo.',
		])
	})

	it('not quoting, "1A" answers when ONE task has open questions', async () => {
		const { thread, stop } = await scene()

		await ingest(thread, `${GIVEN_MENTION_TAG} 1B`)

		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.answer).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'B' })
		expect((await sent()).map(row => row.text)).toEqual(['✅ Anotado para video-na-landing-19: B) Esperar o fim do dia — seguindo.'])
		expect(await threadTurns()).toHaveLength(0)
	})

	it('FALSEADOR — "1A" with TWO tasks asking is ordinary conversation: nothing answered, the orchestrator gets it', async () => {
		const { thread, asked } = await scene(['video-na-landing-19', 'cupom-black-friday-20'])

		const out = await ingest(thread, `${GIVEN_MENTION_TAG} 1A`)

		for (const { stop } of asked) expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.resolvedAt).toBeUndefined()
		expect(out.invocable).toBe(true)
		expect(await sent()).toHaveLength(0)
		expect(await threadTurns()).toHaveLength(1)
	})

	it('an ordinary message is untouched while a question is open', async () => {
		const { thread, stop } = await scene()

		const out = await ingest(thread, `${GIVEN_MENTION_TAG} bom dia, pessoal — alguém viu o deploy?`)

		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.resolvedAt).toBeUndefined()
		expect(out.invocable).toBe(true)
		expect(await sent()).toHaveLength(0)
		expect(await threadTurns()).toHaveLength(1)
	})

	it('unquoted and unaddressed "1A" in a gated group is not for the agent — only a quote skips the mention', async () => {
		const { thread, stop } = await scene()

		const out = await ingest(thread, '1A')

		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.resolvedAt).toBeUndefined()
		expect(out.invocable).toBe(false)
		expect(await sent()).toHaveLength(0)
	})

	it('a late quoted reply to a question already answered takes the ordinary path — never a throw that loses it', async () => {
		const { thread, stop } = await scene()
		await ingest(thread, 'A', stop.askEntryId)

		const late = await ingest(thread, 'B', stop.askEntryId, '5500000000003@s.whatsapp.net')

		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.answer).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'A' })
		expect(await testBed.resolve(ThreadRepository).findEntry(late.entryId)).toEqual(expect.objectContaining({ text: 'B' }))
		expect((await sent()).map(row => row.text)).toHaveLength(1)
	})
})
