import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import {
	CommandQueue,
	DomainEventRepository,
	type ExternalMediator,
	Id,
	LibSqlCommandQueue,
	LibSqlDatabaseDriver,
	MockLoggingService,
} from '@codm/core-typescript'
import { AskAnswerKind, Language, StopKind } from '@codm/contracts-typescript/wire/enums'
import { ThreadStopRaisedEvent } from '@codm/contracts-typescript/wire/events'
import { TestBed, givenIssue, givenThread } from '@test/support'
import { CloudSession, MockCloudSession, MOCK_CLOUD_SESSION_ID, MOCK_CLOUD_USER_ID } from '@shared/services/CloudSession'
import { AskOperator } from '@agent/usecases/AskOperator'
import { AgentRunStopRaisedEvent } from '@agent/events/AgentRunStopRaisedEvent'
import { PublishAgentIntegrationEvents } from '@agent/handlers/PublishAgentIntegrationEvents'
import { RecordStopFromExecution } from '@thread/handlers/RecordStopFromExecution'
import { ThreadRepository } from '@thread/repositories/ThreadRepository'
import { ChannelSender, MockChannelSender } from '@thread/services/ChannelSender'
import { DeliverChannelMessage } from '@thread/usecases/DeliverChannelMessage'

/**
 * FLOW (integration) — 0.13.6, perguntas com recomendada: the WHOLE chain an ask travels, every hop the
 * production one. `AskOperator` (the tool) saves `agent.run.stop_raised` with the ask and the deadline →
 * `PublishAgentIntegrationEvents` bridges it to `integration.thread.stop_raised` (serialized across, as the
 * outbox would) → `RecordStopFromExecution` → `RaiseStop` records the stop and queues the group message →
 * the command queue delivers it → the question's clock starts at the gateway's acceptance.
 *
 * The unit suites prove each hop; this one is what fails if a hop DROPS a field — a `deadlineMinutes` lost
 * on the bridge would leave every question on the 2 h default and every hop's own test green.
 */
describe('Flow: AskOperator with options → the group message → the deadline starts at delivery', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer
	let queue: LibSqlCommandQueue
	let sender: MockChannelSender

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: 'ask-flow-tenant' })
	})

	beforeEach(async () => {
		await testBed.reset()
		// Every override lands BEFORE anything is resolved — a Handler captures its collaborators at resolve time.
		sender = new MockChannelSender()
		testBed.override(ChannelSender, sender)
		queue = new LibSqlCommandQueue(testBed.resolve(LibSqlDatabaseDriver), new MockLoggingService())
		testBed.override(CommandQueue, queue)
		await queue.registerCommandHandler(testBed.resolve(DeliverChannelMessage))
		queue.stopPolling() // deterministic: this suite ticks the queue itself
	})

	afterEach(async () => {
		await queue.close()
	})

	afterAll(async () => {
		await testBed.destroy()
	})

	it('the ask, its number, its entry and its 30-minute deadline survive every hop', async () => {
		const ownerId = Id.value()
		const cloud = new MockCloudSession()
		cloud.setIdentity({
			user: {
				id: MOCK_CLOUD_USER_ID,
				email: 'operator@example.test',
				name: 'Test Operator',
				emailVerified: true,
				language: Language.PT_BR,
			},
			session: { id: MOCK_CLOUD_SESSION_ID, userId: MOCK_CLOUD_USER_ID, expiresAt: new Date('2999-12-31T00:00:00.000Z'), ownerId },
		})
		testBed.override(CloudSession, cloud)
		const thread = await givenThread(testBed, { ownerId })
		const issue = await givenIssue(testBed, { ownerId, threadId: thread.id.value, key: 'video-na-landing-19' })

		// 1. The tool call.
		await testBed.resolve(AskOperator).execute({
			ownerId,
			threadId: thread.id.value,
			issueId: issue.id.value,
			question: 'Publico agora?',
			options: ['Publicar agora', 'Esperar o fim do dia'],
			recommended: 'A',
			deadlineMinutes: 30,
		})
		const [fact] = await testBed.resolve(DomainEventRepository).findByType(AgentRunStopRaisedEvent)
		if (!fact) throw new Error('AskOperator saved no stop fact')

		// 2. The bridge — and the wire: the integration event crosses as JSON.
		const published: ThreadStopRaisedEvent[] = []
		const mediator = { publish: mock(async (event: ThreadStopRaisedEvent) => void published.push(event)) } as unknown as ExternalMediator
		await new PublishAgentIntegrationEvents(mediator).handle(fact)
		const [bridged] = published
		if (!bridged) throw new Error('the bridge published nothing')
		const crossed = new ThreadStopRaisedEvent({ ownerId, payload: JSON.parse(JSON.stringify(bridged.payload)) })

		// 3. The thread records it and queues the group message.
		await testBed.resolve(RecordStopFromExecution).handle(crossed)
		const threads = testBed.resolve(ThreadRepository)
		const stop = await threads.findStop(fact.payload.stopId)
		expect(stop?.kind).toBe(StopKind.QUESTION_ASKED)
		expect(stop?.seq).toBe(1)
		expect(stop?.ask?.default).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'A' })
		expect(stop?.askEntryId).toBeDefined()
		expect(stop?.dueAt).toBeUndefined()
		expect(sender.sent).toHaveLength(0)

		// 4. The queue delivers it: the group gets the question, and its 30 minutes start now.
		const before = Date.now()
		await queue.tick()
		const after = Date.now()
		expect(sender.sent.map(message => message.text)).toEqual([
			[
				'❓ video-na-landing-19 precisa de uma resposta',
				'',
				'Publico agora?',
				'',
				'A) Publicar agora ⭐',
				'',
				'B) Esperar o fim do dia',
				'',
				'Sem resposta em 30 min, sigo com A.',
				'',
				'Responda citando esta mensagem: A, B — ou escreva outra resposta.',
			].join('\n'),
		])
		const due = (await threads.findStop(fact.payload.stopId))?.dueAt?.getTime()
		expect(due).toBeGreaterThanOrEqual(before + 30 * 60_000)
		expect(due).toBeLessThanOrEqual(after + 30 * 60_000)
	})
})
