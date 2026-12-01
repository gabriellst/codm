import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { OutboxDispatcher, type HttpControllerRequest } from '@codm/core-typescript'
import {
	AskAnswerKind,
	MailboxItemKind,
	MailboxTargetKind,
	PermissionPosture,
	StopKind,
	StopResolution,
} from '@codm/contracts-typescript/wire/enums'
import { TestBed, givenIssue, givenStop, givenThread } from '@test/support'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { MailboxRepository } from '@agent/repositories/MailboxRepository'
import { ThreadRepository } from '../repositories/ThreadRepository'
import { ResumeIssueOnStopResolved } from '../handlers/ResumeIssueOnStopResolved'
import { AnswerStopController } from '../controllers/AnswerStop'
import { StopAsk } from '../objects/StopAsk'
import { AnswerStop } from './AnswerStop'

const ANA = '5500000000002@s.whatsapp.net'
const MUTED = '5500000000004@s.whatsapp.net'
const QUESTION = 'A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?'
const LABELS = ['Publicar agora', 'Esperar o fim do dia']

/**
 * 0.13.6 slice A2 — `AnswerStop`, the one door that carries an answer (console, panel and group all use it).
 *
 * What must hold: the answer, who gave it, `ANSWER` and `resolvedAt` land together; the task resumes with the
 * question and the answer in its own words; "Outro" (free text) is always admissible; an option the question
 * does not offer, a stop that asks nothing, a muted person and a stop of another conversation are refused by
 * name; and a SECOND answer is refused (`STOP_ALREADY_RESOLVED`) without a second resume.
 */
describe('AnswerStop — answering a task question', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: MOCK_CLOUD_OWNER_ID })
	})
	beforeEach(async () => {
		await testBed.reset()
		await testBed.spy.register(testBed.resolve(ResumeIssueOnStopResolved))
	})
	afterAll(async () => {
		await testBed.destroy()
	})

	async function givenQuestion(recommended: string | null = 'A') {
		const thread = await givenThread(testBed, {
			ownerId: MOCK_CLOUD_OWNER_ID,
			participants: [
				{ participantId: 'operator', name: 'Operator', source: 'Operator on this machine', canInvoke: true, canElevate: true },
				{ participantId: ANA, name: 'Ana', source: 'Channel group member', canInvoke: true, canElevate: false },
				{ participantId: MUTED, name: 'Caio', source: 'Channel group member', canInvoke: false, canElevate: false },
			],
		})
		const issue = await givenIssue(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, threadId: thread.id.value, key: 'video-na-landing-19' })
		const stop = await givenStop(testBed, {
			threadId: thread.id.value,
			issueId: issue.id.value,
			ask: StopAsk.withOptions({ question: QUESTION, labels: LABELS, recommended: recommended ?? undefined }),
		})
		return { thread, issue, stop }
	}

	const answer = (
		stopId: string,
		value: { kind: AskAnswerKind.OPTION; optionId: string } | { kind: AskAnswerKind.TEXT; text: string },
		by = ANA,
	) => testBed.resolve(AnswerStop).execute({ ownerId: MOCK_CLOUD_OWNER_ID, stopId, answer: value, answeredBy: by })

	/** The resume items queued for the task — through the real outbox and the real handler. */
	async function resumes(issueId: string) {
		await testBed.resolve(OutboxDispatcher).flush()
		const mailbox = testBed.resolve(MailboxRepository)
		const items = []
		for (;;) {
			const item = await mailbox.claimNext('answer-test', 60_000)
			if (!item) break
			items.push(item)
			await mailbox.complete(item.id)
		}
		return items.filter(item => item.targetKind === MailboxTargetKind.ISSUE && item.targetId === issueId)
	}
	const textOf = (item: unknown) => (item as { payload: { text: string } }).payload.text

	it('an option — answer, who, ANSWER and resolvedAt land together; the task resumes with "A) Publicar agora"', async () => {
		const { issue, stop } = await givenQuestion()

		await answer(stop.stopId, { kind: AskAnswerKind.OPTION, optionId: 'A' })

		const answered = await testBed.resolve(ThreadRepository).findStop(stop.stopId)
		expect(answered?.resolution).toBe(StopResolution.ANSWER)
		expect(answered?.resolvedAt).toBeInstanceOf(Date)
		expect(answered?.answer).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'A' })
		expect(answered?.answeredBy).toBe(ANA)

		const [resume, ...rest] = await resumes(issue.id.value)
		expect(rest).toHaveLength(0)
		expect(textOf(resume)).toBe(
			`Resposta à pergunta "${QUESTION}": A) Publicar agora (respondido por Ana)\nContinue esta tarefa com essa resposta.`,
		)
	})

	it('"Outro" — free text is always admissible, also on a 🔒 question with no recommendation', async () => {
		const { issue, stop } = await givenQuestion(null)
		expect(stop.kind).toBe(StopKind.DECISION_REQUESTED)

		await answer(stop.stopId, { kind: AskAnswerKind.TEXT, text: 'Publica só amanhã cedo' })

		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.answer).toEqual({
			kind: AskAnswerKind.TEXT,
			text: 'Publica só amanhã cedo',
		})
		const [resume] = await resumes(issue.id.value)
		expect(textOf(resume)).toBe(
			`Resposta à pergunta "${QUESTION}": Publica só amanhã cedo (respondido por Ana)\nContinue esta tarefa com essa resposta.`,
		)
	})

	it('the answer resumes EVEN when the task already has work queued — it is what the session waits for', async () => {
		const { thread, issue, stop } = await givenQuestion()
		await testBed.resolve(MailboxRepository).enqueue({
			ownerId: MOCK_CLOUD_OWNER_ID,
			targetKind: MailboxTargetKind.ISSUE,
			targetId: issue.id.value,
			kind: MailboxItemKind.STEER,
			posture: PermissionPosture.AUTO,
			payload: { issueId: issue.id.value, threadId: thread.id.value, key: issue.key, title: issue.title, text: 'outra coisa' },
			dedupKey: 'already-queued',
		})

		await answer(stop.stopId, { kind: AskAnswerKind.OPTION, optionId: 'B' })

		const texts = (await resumes(issue.id.value)).map(textOf)
		expect(texts).toHaveLength(2)
		expect(texts.some(text => text.includes('B) Esperar o fim do dia'))).toBe(true)
	})

	it('IDEMPOTENT — a second answer is STOP_ALREADY_RESOLVED and the task resumes ONCE', async () => {
		const { issue, stop } = await givenQuestion()
		await answer(stop.stopId, { kind: AskAnswerKind.OPTION, optionId: 'A' })

		await expect(answer(stop.stopId, { kind: AskAnswerKind.OPTION, optionId: 'B' }, 'operator')).rejects.toMatchObject({
			name: 'STOP_ALREADY_RESOLVED',
		})

		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.answer).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'A' })
		expect(await resumes(issue.id.value)).toHaveLength(1)
	})

	it('refusals by name: an option not offered, a stop that asks nothing, a muted person, another owner', async () => {
		const { thread, issue, stop } = await givenQuestion()
		const plain = await givenStop(testBed, { threadId: thread.id.value, issueId: issue.id.value, kind: StopKind.SERVER_ERROR })

		await expect(answer(stop.stopId, { kind: AskAnswerKind.OPTION, optionId: 'F' })).rejects.toMatchObject({ name: 'ASK_OPTION_UNKNOWN' })
		await expect(answer(plain.stopId, { kind: AskAnswerKind.TEXT, text: 'tenta de novo' })).rejects.toMatchObject({
			name: 'RESOLUTION_NOT_APPLICABLE',
		})
		await expect(answer(stop.stopId, { kind: AskAnswerKind.OPTION, optionId: 'A' }, MUTED)).rejects.toMatchObject({
			name: 'PARTICIPANT_CANNOT_ACT',
		})
		await expect(
			testBed.resolve(AnswerStop).execute({
				ownerId: '00000000-0000-4000-8000-0000000000ee',
				stopId: stop.stopId,
				answer: { kind: AskAnswerKind.OPTION, optionId: 'A' },
				answeredBy: ANA,
			}),
		).rejects.toMatchObject({ name: 'STOP_NOT_FOUND' })
		await expect(
			testBed.resolve(AnswerStop).execute({
				ownerId: MOCK_CLOUD_OWNER_ID,
				stopId: stop.stopId,
				answer: { kind: AskAnswerKind.OPTION, optionId: 'A' },
				answeredBy: ANA,
				threadId: '00000000-0000-4000-8000-0000000000dd',
			}),
		).rejects.toMatchObject({ name: 'STOP_NOT_FOUND' })

		// Every refusal left the question open — nothing resumed.
		expect((await testBed.resolve(ThreadRepository).findStop(stop.stopId))?.resolvedAt).toBeUndefined()
		expect(await resumes(issue.id.value)).toHaveLength(0)
	})

	it('the console door answers as the operator — 204, answeredBy operator', async () => {
		const { stop } = await givenQuestion()

		// Through `execute` — the controller's own schema validates the body, as the HTTP router would.
		const request = {
			url: `/stops/${stop.stopId}/answer`,
			ctx: { ownerId: MOCK_CLOUD_OWNER_ID },
			params: { stopId: stop.stopId },
			body: { kind: AskAnswerKind.TEXT, text: 'Pode publicar' },
		} as unknown as HttpControllerRequest<unknown>
		const response = await testBed.resolve(AnswerStopController).execute(request)

		expect(response.status).toBe(204)
		const answered = await testBed.resolve(ThreadRepository).findStop(stop.stopId)
		expect(answered?.answeredBy).toBe('operator')
		expect(answered?.answer).toEqual({ kind: AskAnswerKind.TEXT, text: 'Pode publicar' })
	})
})
