import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { getNeedsYouPanelQueryKey } from '@codm/client-typescript/typescript'
import type { GetNeedsYouPanelQueryResponse } from '@codm/client-typescript/typescript'
import i18n from '@/lib/i18n'
import { NeedsYouPanel } from '.'

const THREAD = '019e4d24-6524-7041-9e1c-8108180cddae'
const QUESTION = 'A prévia está pronta. Publico o ajuste do cupom agora ou espero o fim do dia?'

/**
 * 0.13.6 slice A2 — a task's QUESTION on the console's Needs-you card: the question, one button per option with
 * ⭐ on the recommended one, the deadline (or 🔒 without a recommendation), and the "Outro" box — always there,
 * and its Send disabled until there is something the SDK's own `answerStopMutationRequestSchema` accepts.
 *
 * The read is seeded straight into the query cache (MSW does not intercept under `bun test`); nothing here
 * clicks an answer, so no request leaves.
 */
describe('NeedsYouPanel — a task question', () => {
	let root: Root | null = null
	let host: HTMLElement | null = null

	beforeEach(async () => {
		await i18n.changeLanguage('pt')
	})
	afterEach(() => {
		act(() => root?.unmount())
		host?.remove()
		root = null
		host = null
	})

	function render(stops: GetNeedsYouPanelQueryResponse['stops']): HTMLElement {
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } })
		queryClient.setQueryData(getNeedsYouPanelQueryKey(THREAD), { stops })
		const element = document.createElement('div')
		document.body.appendChild(element)
		host = element
		root = createRoot(element)
		act(() => {
			root?.render(
				<QueryClientProvider client={queryClient}>
					<NeedsYouPanel threadId={THREAD} />
				</QueryClientProvider>,
			)
		})
		return element
	}

	const base = {
		stopId: '019e4d24-6524-7041-9e1c-8108180cdd01',
		issueId: '019e4d24-6524-7041-9e1c-8108180cdd02',
		issueKey: 'video-na-landing-19',
		title: 'Uma tarefa fez uma pergunta',
		detail: QUESTION,
		raisedAt: '2026-11-30T12:00:00.000Z',
		availableResolutions: [],
	}
	const options = [
		{ id: 'A', label: 'Publicar agora' },
		{ id: 'B', label: 'Esperar o fim do dia' },
	]

	it('with a recommendation — the options, ⭐ on the recommended one, the deadline and "Outro"', () => {
		const view = render([
			{
				...base,
				kind: 'QUESTION_ASKED',
				ask: {
					kind: 'QUESTION_ASKED',
					code: 'video-na-landing-19 · D1',
					question: QUESTION,
					reply: { kind: 'OPTION', options },
					defaultLabel: 'Publicar agora',
					defaultOptionId: 'A',
					dueAt: '2026-11-30T14:00:00.000Z',
					number: 1,
				},
			},
		])

		expect(view.textContent).toContain(QUESTION)
		const buttons = [...view.querySelectorAll('button')].map(button => button.textContent)
		expect(buttons).toContain('A) Publicar agora ⭐')
		expect(buttons).toContain('B) Esperar o fim do dia')
		expect(view.textContent).toContain('segue com a ⭐')
		expect(view.querySelector(`input[aria-label="${i18n.t('session.ask.other')}"]`)).not.toBeNull()
		const send = [...view.querySelectorAll('button')].find(button => button.textContent === i18n.t('session.ask.send'))
		expect(send?.disabled).toBe(true)
	})

	it('without a recommendation — no ⭐, 🔒 until someone answers', () => {
		const view = render([
			{
				...base,
				kind: 'DECISION_REQUESTED',
				ask: {
					kind: 'DECISION_REQUESTED',
					code: 'video-na-landing-19 · D1',
					question: QUESTION,
					reply: { kind: 'OPTION', options },
					releaseRequired: false,
					number: 1,
				},
			},
		])

		expect(view.textContent).not.toContain('⭐')
		expect(view.textContent).toContain(i18n.t('session.ask.blocked'))
		expect(view.querySelector(`input[aria-label="${i18n.t('session.ask.other')}"]`)).not.toBeNull()
	})

	it('a stop that asks nothing keeps its bare resolution buttons', () => {
		const view = render([{ ...base, kind: 'SERVER_ERROR', availableResolutions: ['RETRY', 'TAKE_OVER'] }])

		expect(view.querySelector(`input[aria-label="${i18n.t('session.ask.other')}"]`)).toBeNull()
		expect(view.querySelectorAll('button')).toHaveLength(2)
	})
})
