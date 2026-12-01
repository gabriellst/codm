import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { AskAnswerKind, StopResolution } from '@codm/contracts-typescript/wire/enums'
import { TestBed, givenIssue, givenStop, givenThread } from '@test/support'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { StopAsk } from '../objects/StopAsk'
import { GetNeedsYouPanel } from './GetNeedsYouPanel'

/**
 * B4 AC-9, closed here — flagged as a gap at the B4 closure and not covered by any existing test.
 * `stop-control-plane.flow.test.ts` proves a thread-level stop (no issue) MATERIALIZES and RESOLVES;
 * it never calls `GetNeedsYouPanel`, so nothing proved the `leftJoin` that replaced the `innerJoin`
 * (when `issue_stops.issue_id` went nullable) actually keeps the stop in the panel's output instead of
 * silently dropping it. An `innerJoin` regression here would pass every other suite in the repo.
 */
describe('GetNeedsYouPanel — a thread-level stop is not dropped by the join (B4 AC-9)', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: MOCK_CLOUD_OWNER_ID })
	})
	beforeEach(async () => {
		await testBed.reset()
	})
	afterAll(async () => {
		await testBed.destroy()
	})

	it('FALSIFIER — a stop with NO issueId is listed, with issueId/issueKey UNDEFINED (not dropped by the leftJoin)', async () => {
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID })
		await givenStop(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value, title: 'Approve the campaign?' })

		const panel = await testBed.resolve(GetNeedsYouPanel).execute({ ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value })

		expect(panel.stops).toHaveLength(1)
		expect(panel.stops[0]?.issueId).toBeUndefined()
		expect(panel.stops[0]?.issueKey).toBeUndefined()
		expect(panel.stops[0]?.title).toBe('Approve the campaign?')
	})

	it('a stop WITH an issue still carries issueId + issueKey — the leftJoin resolves the key when there is one', async () => {
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID })
		const issue = await givenIssue(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value, key: 'ISS-42' })
		await givenStop(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value, issueId: issue.id.value })

		const panel = await testBed.resolve(GetNeedsYouPanel).execute({ ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value })

		expect(panel.stops).toHaveLength(1)
		expect(panel.stops[0]?.issueId).toBe(issue.id.value)
		expect(panel.stops[0]?.issueKey).toBe('ISS-42')
	})

	it('0.13.6 — a task QUESTION carries its view: options, ⭐ recommended, number; a stop that asks nothing carries none', async () => {
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID })
		const issue = await givenIssue(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value, key: 'video-na-landing-19' })
		await givenStop(testBed, {
			threadId: thread.id.value,
			issueId: issue.id.value,
			ask: StopAsk.withOptions({ question: 'Publico agora?', labels: ['Publicar agora', 'Esperar'], recommended: 'A' }),
		})
		await givenStop(testBed, { threadId: thread.id.value, issueId: issue.id.value })

		const panel = await testBed.resolve(GetNeedsYouPanel).execute({ ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value })

		const asked = panel.stops.find(stop => stop.ask)
		expect(asked?.ask).toEqual(
			expect.objectContaining({
				question: 'Publico agora?',
				reply: {
					kind: AskAnswerKind.OPTION,
					options: [
						{ id: 'A', label: 'Publicar agora' },
						{ id: 'B', label: 'Esperar' },
					],
				},
				defaultOptionId: 'A',
				number: 1,
			}),
		)
		// Only a bare button's resolution — answering goes through its own door.
		expect(asked?.availableResolutions).toEqual([StopResolution.TAKE_OVER])
		expect(panel.stops.filter(stop => !stop.ask)).toHaveLength(1)
	})
})
