import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { TestBed, testId } from '@test/support'
import { DomainEventRepository } from '@codm/core-typescript'
import { AskAnswerKind, StopKind } from '@codm/contracts-typescript/wire/enums'
import { AskOperator } from './AskOperator'
import { AgentRunStopRaisedEvent } from '../events/AgentRunStopRaisedEvent'
import { FactSource } from '../enums'

/**
 * REVIEW FINDING (MAJOR) — `AskOperator` was exercised by ZERO tests before this file. `git grep -n
 * AskOperator` across every `*.test.ts` returned only two hits, both comments; `E2eMcpDriver` never
 * declares the operation; and `tests/flows/stop-control-plane.flow.test.ts` HAND-CONSTRUCTS an
 * `AgentRunStopRaisedEvent`, which proves the bridge/card leg but neither (a) the fire-and-forget
 * `{delivered:true}` return without an external signal, nor (b) that `AskOperator` emits EXACTLY ONE
 * `AgentRunStopRaisedEvent` with `detail === question` — the domain event
 * `PublishAgentIntegrationEvents.test.ts` already proves maps 1:1 to `integration.thread.stop_raised`,
 * `detail` included. This file closes both, colocated, per AC-6.10.
 */
const COUNTED = ['events', 'outbox'] as const

describe('AskOperator — fire-and-forget, exactly one stop fact (AC-6.10)', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer

	const ownerId = testId('ask-operator', 'owner')
	const issueId = testId('ask-operator', 'issue')
	const threadId = testId('ask-operator', 'thread')
	const question = 'Should I drop the legacy `pix_orders` table, or keep it for the migration window?'

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId })
	})
	beforeEach(async () => {
		await testBed.reset()
	})
	afterAll(async () => {
		await testBed.destroy()
	})

	/**
	 * AC-6.10(a) — FIRE-AND-FORGET, PROVED, NOT PROMISED. Raced against a short timeout instead of just
	 * timed: an implementation that (wrongly) awaited an external signal — an operator reply, a
	 * pub/sub subscription, anything — would never resolve inside the race, so this rejects on the
	 * timeout rather than merely being slow. That is the falsifier the AC names: "must blow up by
	 * timeout, not pass by having resolved fast enough."
	 */
	it('resolves WITHOUT any external signal — races a timeout that only a blocking implementation could lose', async () => {
		const useCase = testBed.resolve(AskOperator)

		const result = await Promise.race([
			useCase.execute({ ownerId, issueId, threadId, question }),
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('AskOperator did not resolve — it is blocking on an external signal')), 200),
			),
		])

		expect(result).toEqual({ delivered: true, stopId: expect.any(String) })
	})

	/**
	 * AC-6.10(b) — EXACTLY ONE stop fact, `kind` fixed by the HANDLER (never chosen by the caller —
	 * there is no `kind` in `AskOperatorInputSchema`), `detail === question` verbatim. Counted on the
	 * ledger AND the outbox — not a single `find` — so a hypothetical double-publish (e.g. one call
	 * that both raises a stop AND records a duplicate) cannot hide behind "a row exists".
	 */
	it('produces EXACTLY ONE AgentRunStopRaisedEvent, kind DECISION_REQUESTED, detail === question, counted on events + outbox', async () => {
		const useCase = testBed.resolve(AskOperator)
		const eventRepo = testBed.resolve(DomainEventRepository)
		const before = await testBed.probe().snapshot(COUNTED)

		const out = await useCase.execute({ ownerId, issueId, threadId, question })
		expect(out.delivered).toBe(true)

		const stops = await eventRepo.findByType(AgentRunStopRaisedEvent)
		expect(stops).toHaveLength(1)
		expect(stops[0]?.payload.stopId).toBe(out.stopId)
		expect(stops[0]?.payload.kind).toBe(StopKind.DECISION_REQUESTED)
		expect(stops[0]?.payload.detail).toBe(question)
		expect(stops[0]?.payload.source).toBe(FactSource.DECLARED)

		const after = await testBed.probe().snapshot(COUNTED)
		expect(after.events).toBe(before.events + 1)
		expect(after.outbox).toBe(before.outbox + 1)
	})
})

/**
 * 0.13.6 — perguntas com recomendada e "Outro" (`.specs/2026-11-30-perguntas-com-recomendada-design.md`).
 * With `options` the call declares an ASK: ids A.. in order, the kind decided by whether a recommendation
 * exists, and a bad recommendation refused ON THE CALL (never later, behind the outbox).
 */
describe('AskOperator — options, the recommended one and the deadline (0.13.6)', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer

	const ownerId = testId('ask-operator-options', 'owner')
	const issueId = testId('ask-operator-options', 'issue')
	const threadId = testId('ask-operator-options', 'thread')
	const question = 'Publico o ajuste do cupom agora ou espero o fim do dia?'
	const options = ['Publicar agora', 'Esperar o fim do dia']

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId })
	})
	beforeEach(async () => {
		await testBed.reset()
	})
	afterAll(async () => {
		await testBed.destroy()
	})

	/** The ONE stop fact the call saved — a second one would be a double raise, so it is refused here. */
	const onlyFact = async () => {
		const facts = await testBed.resolve(DomainEventRepository).findByType(AgentRunStopRaisedEvent)
		if (facts.length !== 1) throw new Error(`expected exactly one stop fact, found ${facts.length}`)
		return facts[0]!.payload
	}

	it('with a recommended option it is a QUESTION_ASKED carrying the ask and the deadline', async () => {
		await testBed.resolve(AskOperator).execute({ ownerId, issueId, threadId, question, options, recommended: 'A', deadlineMinutes: 30 })

		const fact = await onlyFact()
		expect(fact.kind).toBe(StopKind.QUESTION_ASKED)
		expect(fact.detail).toBe(question)
		expect(fact.ask).toEqual({
			question,
			options: [
				{ id: 'A', label: 'Publicar agora' },
				{ id: 'B', label: 'Esperar o fim do dia' },
			],
			default: { kind: AskAnswerKind.OPTION, optionId: 'A' },
			effects: [],
		})
		expect(fact.deadlineMinutes).toBe(30)
	})

	it('without a recommendation it is a DECISION_REQUESTED — and a deadline means nothing there', async () => {
		await testBed.resolve(AskOperator).execute({ ownerId, issueId, threadId, question, options, deadlineMinutes: 30 })

		const fact = await onlyFact()
		expect(fact.kind).toBe(StopKind.DECISION_REQUESTED)
		expect(fact.ask?.default).toBeUndefined()
		expect(fact.deadlineMinutes).toBeUndefined()
	})

	it('without options it is still an ask — a 🔒 decision answered by "Outro", so the panel shows it (dono, 30/11)', async () => {
		await testBed.resolve(AskOperator).execute({ ownerId, issueId, threadId, question })

		const fact = await onlyFact()
		expect(fact.kind).toBe(StopKind.DECISION_REQUESTED)
		expect(fact.ask?.question).toBe(question)
		expect(fact.ask?.options).toEqual([])
		expect(fact.ask?.default).toBeUndefined()
		expect(fact.deadlineMinutes).toBeUndefined()
	})

	it('FALSEADOR — a recommendation that names no option is refused on the call, and nothing is raised', async () => {
		await expect(
			testBed.resolve(AskOperator).execute({ ownerId, issueId, threadId, question, options, recommended: 'C' }),
		).rejects.toMatchObject({ name: 'ASK_OPTION_UNKNOWN' })
		await expect(testBed.resolve(AskOperator).execute({ ownerId, issueId, threadId, question, recommended: 'A' })).rejects.toMatchObject({
			name: 'ASK_OPTION_UNKNOWN',
		})
		expect(await testBed.resolve(DomainEventRepository).findByType(AgentRunStopRaisedEvent)).toHaveLength(0)
	})

	it('the tool body bounds what the model may declare — 2 to 6 options, 15 min to 48 h', async () => {
		const useCase = testBed.resolve(AskOperator)
		await expect(useCase.execute({ ownerId, issueId, threadId, question, options: ['Só uma'] })).rejects.toBeDefined()
		await expect(
			useCase.execute({ ownerId, issueId, threadId, question, options: ['1', '2', '3', '4', '5', '6', '7'] }),
		).rejects.toBeDefined()
		await expect(
			useCase.execute({ ownerId, issueId, threadId, question, options, recommended: 'A', deadlineMinutes: 10 }),
		).rejects.toBeDefined()
		await expect(
			useCase.execute({ ownerId, issueId, threadId, question, options, recommended: 'A', deadlineMinutes: 2881 }),
		).rejects.toBeDefined()
	})
})
