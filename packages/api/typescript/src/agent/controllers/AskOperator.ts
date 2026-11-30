import { injectable } from 'tsyringe-neo'
import { Controller, HttpStatusCode, z } from '@codm/core-typescript'
import { McpScope } from '@codm/contracts-typescript/wire/enums'
import { CloudSessionMiddleware } from '@shared/middlewares'
import { AgentRunIdentityCtxSchema } from '../types/AgentRunIdentity'
import { AskOperator, AskOperatorInputSchema, AskOperatorOutputSchema } from '../usecases/AskOperator'

export const AskOperatorControllerInputSchema = z
	.object({
		// The run identity, composed so Zod does not strip it — its `issueId` is who is calling (the hold gate).
		ctx: z.object({ ownerId: z.uuid() }).extend(AgentRunIdentityCtxSchema.shape),
		params: AskOperatorInputSchema.pick({ threadId: true, issueId: true }),
		// `{ question, options?, recommended?, deadlineMinutes? }` — and the absence of `kind` is the
		// contract, not an omission. The generated tool's `inputSchema` is derived from this object, so "the
		// model cannot choose the kind here" is a structural property of the emitted schema rather than a
		// rule somebody has to remember (AC-6.10(c)): the kind follows from what it declared (0.13.6).
		body: AskOperatorInputSchema.pick({ question: true, options: true, recommended: true, deadlineMinutes: true }),
	})
	.example([
		{
			ctx: { ownerId: '00000000-0000-4000-8000-000000000001' },
			params: { threadId: '019e4d24-6524-7041-9e1c-8108180cddae', issueId: '019e4d24-6524-7041-9e1c-8108180cddaf' },
			body: { question: 'Should the refund be full or partial for orders older than 90 days?' },
		},
		{
			ctx: { ownerId: '00000000-0000-4000-8000-000000000001' },
			params: { threadId: '019e4d24-6524-7041-9e1c-8108180cddae', issueId: '019e4d24-6524-7041-9e1c-8108180cddaf' },
			body: {
				question: 'A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?',
				options: ['Publicar agora', 'Esperar o fim do dia'],
				recommended: 'A',
			},
		},
	])
export const AskOperatorControllerOutputSchema = AskOperatorOutputSchema.example([
	{ delivered: true, stopId: '019e4d24-6524-7041-9e1c-8108180cdda0' },
])

/**
 * Ask the human a question, FIRE-AND-FORGET. It returns as soon as the question is durable and never
 * waits for an answer: on a night with nobody awake a blocking tool would hang the run until the
 * watchdog, and the operator would wake to a dead run instead of a question.
 *
 * Without `options` the question lands as a `HUMAN_REQUESTED` stop, so it appears on the Needs-you card
 * the product already renders — with the question itself as the card's title, because
 * `MaterializeIssueFromExecution` promotes `detail` to `title` for that one kind.
 *
 * With `options` (0.13.6, perguntas com recomendada) it is an ASK: alternatives A, B, … put to the group in
 * one message, people may always answer something else ("Outro"). With a `recommended` option it is a
 * QUESTION_ASKED — the task goes on with it when nobody answers by the deadline; without one, a
 * DECISION_REQUESTED — the task waits for a person.
 */
@injectable()
export class AskOperatorController extends Controller<typeof AskOperatorControllerInputSchema, typeof AskOperatorControllerOutputSchema> {
	/** Reachable as an MCP tool under this surface — see `agent/mcp/exposure.ts`. */
	static override readonly mcpScopes = [McpScope.ISSUE_HANDLING, McpScope.orchestration]
	readonly path = '/threads/:threadId/issues/:issueId/operator-questions'
	readonly method = 'post' as const
	readonly description =
		'Ask the group a question (fire-and-forget). Give 2-6 short options and mark the one you recommend; people can always answer something else'
	readonly inputSchema = AskOperatorControllerInputSchema
	readonly outputSchema = AskOperatorControllerOutputSchema
	override middlewares = [CloudSessionMiddleware]
	constructor(private useCase: AskOperator) {
		super()
	}
	async handle(request: this['input']): Promise<this['output']> {
		const data = await this.useCase.execute({
			ownerId: request.ctx.ownerId,
			threadId: request.params.threadId,
			issueId: request.params.issueId,
			actingIssueId: request.ctx.agentIdentity?.issueId,
			question: request.body.question,
			options: request.body.options,
			recommended: request.body.recommended,
			deadlineMinutes: request.body.deadlineMinutes,
		})
		return { status: HttpStatusCode.ACCEPTED, data }
	}
}
