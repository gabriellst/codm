import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { channels, scheduledCommands } from '@codm/contracts/db'
import { eq } from 'drizzle-orm'
import { CommandQueue, LibSqlCommandQueue, LibSqlDatabaseDriver, MockLoggingService, OutboxDispatcher } from '@codm/core-typescript'
import {
	AskAnswerKind,
	ChannelStatus,
	IssueStatus,
	Language,
	MailboxTargetKind,
	MessageAuthor,
	StopResolution,
} from '@codm/contracts-typescript/wire/enums'
import { TestBed, givenChannel, givenIssue, givenStop, givenThread } from '@test/support'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { MailboxRepository } from '@agent/repositories/MailboxRepository'
import { ThreadRepository } from '../repositories/ThreadRepository'
import { ConsumedMessageRepository } from '../repositories/ConsumedMessageRepository'
import { ResumeIssueOnStopResolved } from '../handlers/ResumeIssueOnStopResolved'
import { StopAsk } from '../objects/StopAsk'
import type { Stop, Thread } from '../entities/Thread'
import { AnswerStop } from './AnswerStop'
import { APPLY_DEFAULT_GRACE_AFTER_RECONNECT_MS, ApplyDueQuestionDefaults } from './ApplyDueQuestionDefaults'
import { DeliverChannelMessage } from './DeliverChannelMessage'
import { BLOCKED_REMINDER_EVERY_MS, RemindBlockedDecisions } from './RemindBlockedDecisions'

const QUESTION = 'A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?'
const LABELS = ['Publicar agora', 'Esperar o fim do dia']
const HOUR = 60 * 60 * 1000

/**
 * 0.13.6 slice A2 — the two clocks of an unanswered question.
 *
 *  - WITH a recommended option (⭐, `QUESTION_ASKED`): past its deadline the task goes on with it — the stop is
 *    `DEFAULT_APPLIED` with `{kind: DEFAULT}`, the group gets ONE literal notice replying to the question, the
 *    task resumes; a second sweep applies nothing.
 *  - WITHOUT one (🔒 `DECISION_REQUESTED`): the group is reminded every 4 h — none before 4 h, one at 4 h, the
 *    next at 8 h — and never again once somebody answers.
 */
describe('the clocks of an unanswered question', () => {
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

	/** What was queued to go to the group, with the platform message each one replies to. */
	const sent = async () =>
		(await driver.db.select().from(scheduledCommands))
			.filter(row => row.name === 'deliver_channel_message')
			.map(row => row.input as { text: string; quotedMessageId?: string })

	async function scene(recommended: string | null, status: ChannelStatus = ChannelStatus.CONNECTED, issueStatus?: IssueStatus) {
		const { channelId } = await givenChannel(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, status })
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, channelId })
		thread.configureLanguage(Language.PT_BR)
		await testBed.resolve(ThreadRepository).save(thread)
		const issue = await givenIssue(testBed, { threadId: thread.id.value, key: 'video-na-landing-19', status: issueStatus })
		const stop = await givenStop(testBed, {
			threadId: thread.id.value,
			issueId: issue.id.value,
			ask: StopAsk.withOptions({ question: QUESTION, labels: LABELS, recommended: recommended ?? undefined }),
		})
		return { thread, issue, stop }
	}

	/** The question reaches the group through the real delivery leg — which is what starts its clock. */
	async function deliver(thread: Thread, stop: Stop, deadlineMinutes?: number): Promise<{ dueAt?: Date; platformId?: string }> {
		await testBed.resolve(DeliverChannelMessage).execute({
			ownerId: thread.ownerId,
			channelId: thread.channelId,
			contactExternalId: thread.contactRef.externalId,
			text: QUESTION,
			author: MessageAuthor.SYSTEM,
			replyEntryId: stop.askEntryId,
			replyThreadId: thread.id.value,
			askDeadlineMinutes: deadlineMinutes,
		})
		const platformId = stop.askEntryId ? await testBed.resolve(ConsumedMessageRepository).findPlatformId(stop.askEntryId) : undefined
		return { dueAt: (await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.dueAt, platformId }
	}

	const sweep = (now: Date) => testBed.resolve(ApplyDueQuestionDefaults).execute({ now })
	const remind = (now: Date) => testBed.resolve(RemindBlockedDecisions).execute({ now })

	describe('the deadline of a question with a recommended option', () => {
		it('nothing before the deadline; past it, DEFAULT_APPLIED once, the literal notice, the task resumes', async () => {
			const { thread, issue, stop } = await scene('A')
			const { dueAt, platformId } = await deliver(thread, stop, 120)
			if (!dueAt) throw new Error('the delivery started no clock')

			expect((await sweep(new Date(dueAt.getTime() - 1000))).appliedStopIds).toEqual([])
			expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.resolvedAt).toBeUndefined()

			expect((await sweep(new Date(dueAt.getTime() + 1000))).appliedStopIds).toEqual([stop.stopId])

			const applied = await testBed.resolve(ThreadRepository).findStop(stop.stopId)
			expect(applied?.resolution).toBe(StopResolution.DEFAULT_APPLIED)
			expect(applied?.answer).toEqual({ kind: AskAnswerKind.DEFAULT, default: { kind: AskAnswerKind.OPTION, optionId: 'A' } })
			expect(applied?.answeredBy).toBeUndefined()
			expect(await sent()).toEqual([
				expect.objectContaining({ text: '⏱️ Sem resposta em 2 h, sigo com A) Publicar agora.', quotedMessageId: platformId }),
			])

			await testBed.resolve(OutboxDispatcher).flush()
			const resume = await testBed.resolve(MailboxRepository).claimNext('deadline-test', 60_000, [MailboxTargetKind.ISSUE])
			expect(resume?.targetId).toBe(issue.id.value)
			expect((resume?.payload as { text?: string } | undefined)?.text).toBe(
				`Ninguém respondeu à pergunta "${QUESTION}" no prazo — siga com a recomendada: A) Publicar agora\nContinue esta tarefa de onde parou.`,
			)

			// A second sweep (the next minute, a restart) applies nothing and says nothing.
			expect((await sweep(new Date(dueAt.getTime() + 61_000))).appliedStopIds).toEqual([])
			expect(await sent()).toHaveLength(1)
		})

		it('FALSEADOR — a channel that JUST reconnected waits the grace: the backlog may hold an answer sent in time', async () => {
			const { thread, stop } = await scene('A')
			const { dueAt } = await deliver(thread, stop, 120)
			if (!dueAt) throw new Error('the delivery started no clock')
			// The gateway wrote CONNECTED one minute after the deadline (a restart, a reconnect).
			const reconnectedAt = new Date(dueAt.getTime() + 60_000)
			await driver.db.update(channels).set({ updatedAt: reconnectedAt }).where(eq(channels.id, thread.channelId))

			expect((await sweep(new Date(reconnectedAt.getTime() + APPLY_DEFAULT_GRACE_AFTER_RECONNECT_MS - 1000))).appliedStopIds).toEqual([])
			expect(await sent()).toEqual([])
			expect((await sweep(new Date(reconnectedAt.getTime() + APPLY_DEFAULT_GRACE_AFTER_RECONNECT_MS + 1000))).appliedStopIds).toEqual([
				stop.stopId,
			])
		})

		it('the notice says the deadline the group was promised — 1 h 30 min', async () => {
			const { thread, stop } = await scene('B')
			const { dueAt } = await deliver(thread, stop, 90)
			if (!dueAt) throw new Error('the delivery started no clock')

			await sweep(new Date(dueAt.getTime() + 1000))

			expect((await sent()).map(row => row.text)).toEqual(['⏱️ Sem resposta em 1 h 30 min, sigo com B) Esperar o fim do dia.'])
		})

		it('an answer first — the deadline applies nothing', async () => {
			const { thread, stop } = await scene('A')
			const { dueAt } = await deliver(thread, stop, 120)
			if (!dueAt) throw new Error('the delivery started no clock')
			await testBed.resolve(AnswerStop).execute({
				ownerId: MOCK_CLOUD_OWNER_ID,
				stopId: stop.stopId,
				answer: { kind: AskAnswerKind.OPTION, optionId: 'B' },
				answeredBy: 'operator',
			})

			expect((await sweep(new Date(dueAt.getTime() + 1000))).appliedStopIds).toEqual([])
			expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.resolution).toBe(StopResolution.ANSWER)
			expect(await sent()).toHaveLength(0)
		})

		it('a task already finished — the deadline applies nothing and says nothing', async () => {
			const { thread, stop } = await scene('A', ChannelStatus.CONNECTED, IssueStatus.COMPLETED)
			const { dueAt } = await deliver(thread, stop, 120)
			if (!dueAt) throw new Error('the delivery started no clock')

			expect((await sweep(new Date(dueAt.getTime() + 1000))).appliedStopIds).toEqual([])
			expect(await sent()).toHaveLength(0)
		})

		it('a question never delivered never falls due; a channel down waits', async () => {
			const undelivered = await scene('A')
			expect((await sweep(new Date(Date.now() + 100 * HOUR))).appliedStopIds).toEqual([])
			expect((await testBed.resolve(ThreadRepository).findStop(undelivered.stop.stopId))?.resolvedAt).toBeUndefined()

			const offline = await scene('A', ChannelStatus.DISCONNECTED)
			const { dueAt } = await deliver(offline.thread, offline.stop, 120)
			if (!dueAt) throw new Error('the delivery started no clock')
			const result = await sweep(new Date(dueAt.getTime() + 1000))
			expect(result.appliedStopIds).toEqual([])
			expect(result.waitingStopIds).toEqual([offline.stop.stopId])
		})
	})

	describe('the 🔒 reminder of a question without a recommended option', () => {
		const REMINDER =
			'🔒 video-na-landing-19 continua parada esperando resposta: "A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?" — responda citando a mensagem da pergunta.'

		it('none before 4 h, one at 4 h, none in between, the next at 8 h — replying to the question', async () => {
			const { thread, stop } = await scene(null)
			const { platformId } = await deliver(thread, stop)
			const raised = stop.raisedAt.getTime()

			expect((await remind(new Date(raised + BLOCKED_REMINDER_EVERY_MS - 60_000))).remindedStopIds).toEqual([])
			expect(await sent()).toHaveLength(0)

			expect((await remind(new Date(raised + 4 * HOUR))).remindedStopIds).toEqual([stop.stopId])
			expect(await sent()).toEqual([expect.objectContaining({ text: REMINDER, quotedMessageId: platformId })])

			expect((await remind(new Date(raised + 4 * HOUR + 30 * 60_000))).remindedStopIds).toEqual([])
			expect((await remind(new Date(raised + 8 * HOUR - 60_000))).remindedStopIds).toEqual([])
			expect((await remind(new Date(raised + 8 * HOUR))).remindedStopIds).toEqual([stop.stopId])
			expect((await sent()).map(row => row.text)).toEqual([REMINDER, REMINDER])
		})

		it('stops once somebody answers', async () => {
			const { thread, stop } = await scene(null)
			await deliver(thread, stop)
			const raised = stop.raisedAt.getTime()
			await remind(new Date(raised + 4 * HOUR))

			await testBed.resolve(AnswerStop).execute({
				ownerId: MOCK_CLOUD_OWNER_ID,
				stopId: stop.stopId,
				answer: { kind: AskAnswerKind.TEXT, text: 'Pode esperar' },
				answeredBy: 'operator',
			})

			expect((await remind(new Date(raised + 8 * HOUR))).remindedStopIds).toEqual([])
			expect((await remind(new Date(raised + 12 * HOUR))).remindedStopIds).toEqual([])
			expect(await sent()).toHaveLength(1)
		})

		it('a task already finished is never reminded — the 🔒 would never end', async () => {
			const { thread, stop } = await scene(null, ChannelStatus.CONNECTED, IssueStatus.COMPLETED)
			await deliver(thread, stop)

			expect((await remind(new Date(stop.raisedAt.getTime() + 4 * HOUR))).remindedStopIds).toEqual([])
			expect(await sent()).toHaveLength(0)
		})

		it('a question WITH a recommended option is never reminded — its deadline speaks for it', async () => {
			const { thread, stop } = await scene('A')
			await deliver(thread, stop, 2880)

			expect((await remind(new Date(stop.raisedAt.getTime() + 8 * HOUR))).remindedStopIds).toEqual([])
		})
	})
})
