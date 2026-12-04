import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configureClient } from '@codm/client-typescript/http'
import type {
	GetPanelIdentityQueryResponse,
	GetPanelIssueQueryResponse,
	ListPanelGroupsQueryResponse,
} from '@codm/client-typescript/typescript-cloud'
import { formatTimeOfDay } from '@/lib/format'
import i18n from '@/lib/i18n'
import { useDialogStore } from '@/stores/useDialogStore'
import { fetchStub } from '../../tests/support/fetchStub'
import { PanelApp } from './PanelApp'
import {
	ARTIFACT_IMAGE_URL,
	ARTIFACT_LINK_URL,
	ASK_DUE_AT,
	ISSUE_APP12,
	PANEL_BOARD,
	PANEL_BOARD_LOOPS,
	PANEL_GROUPS,
	PANEL_GROUPS_ONE,
	PANEL_ISSUE_APP12,
	PANEL_ISSUE_APP12_ASKS,
	PANEL_ME_MEMBER,
	PANEL_ME_NOBODY,
	PANEL_ME_RELEASER,
	PANEL_MEMBERS,
	PANEL_TOKEN,
	STOP_D1,
	STOP_D2,
	STOP_Q1,
} from './panelFixtures'
import { usePanelActionStore } from './usePanelAction'

/**
 * The cloud panel in happy-dom, against the SDK's real generated hooks and client — only the network boundary is
 * stubbed (`fetch`, counted and answered per route), so what is asserted is what the page would send and show.
 * Assertions read the catalog (rail `i18n-assertions`).
 */

const ORIGIN = 'http://panel.test'
const BASE = `/panel/g/${PANEL_TOKEN}`

/** happy-dom starts at about:blank, where the address cannot carry a path or a hash; give it the panel's. */
function setURL(url: string) {
	const happy = 'happyDOM' in window ? window.happyDOM : undefined
	if (!happy || typeof happy !== 'object' || !('setURL' in happy) || typeof happy.setURL !== 'function')
		throw new Error('happy-dom setURL unavailable')
	happy.setURL(url)
}

interface Sent {
	method: string
	path: string
	body: unknown
}

interface Routes {
	board?: { status: number; body?: unknown }
	issue?: GetPanelIssueQueryResponse
	me?: GetPanelIdentityQueryResponse
	groups?: ListPanelGroupsQueryResponse
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let sent: Sent[] = []
let routes: Routes = {}
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>
let root: Root | null = null
let host: HTMLElement | null = null

async function answer(request: Request): Promise<Response> {
	const url = new URL(request.url)
	const path = url.pathname
	const body = request.method === 'GET' ? undefined : JSON.parse((await request.clone().text()) || '{}')
	sent.push({ method: request.method, path, body })
	if (path === `${BASE}/board`) return json(routes.board?.body ?? PANEL_BOARD, routes.board?.status ?? 200)
	if (path === `${BASE}/me`) return json(routes.me ?? PANEL_ME_RELEASER)
	if (path === `${BASE}/members`) return json(PANEL_MEMBERS)
	if (path === `${BASE}/groups`) return json(routes.groups ?? PANEL_GROUPS_ONE)
	if (path === `${BASE}/issues/${ISSUE_APP12}`) return json(routes.issue ?? PANEL_ISSUE_APP12)
	if (path === `${BASE}/actions` && request.method === 'POST')
		return json({ actionId: '9a9a9a9a-1a2b-4c3d-8e4f-000000000001', status: 'PENDING' })
	if (path.startsWith(`${BASE}/actions/`)) return json({ actionId: path.split('/').pop(), kind: 'ANSWER_ASK', status: 'PENDING' })
	if (path === `${BASE}/identify`) return json({})
	if (path === `${BASE}/verify`) return json({ member: { memberId: 'member-ana', name: 'Ana Ribeiro', canRelease: true } })
	return json({ code: 'PANEL_NOT_FOUND' }, 404)
}

async function mount(hash = '') {
	setURL(`${ORIGIN}${BASE}${hash}`)
	host = document.createElement('div')
	document.body.appendChild(host)
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	await act(async () => {
		root = createRoot(host as HTMLElement)
		root.render(
			<QueryClientProvider client={client}>
				<PanelApp token={PANEL_TOKEN} />
			</QueryClientProvider>,
		)
	})
}

/** Waits (inside act) until `find` returns something — the queries resolve over a few ticks. */
async function waitFor<T>(find: () => T | null | undefined | false, timeoutMs = 3000): Promise<T> {
	const started = Date.now()
	for (;;) {
		const found = find()
		if (found) return found
		if (Date.now() - started > timeoutMs) throw new Error('waitFor: timed out')
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20))
		})
	}
}

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const buttonWithText = (text: string) => all('button').find(button => button.textContent?.trim() === text)
/** An open ask's card in the pinned block, by its stop. */
const askCard = (stopId: string) => document.querySelector<HTMLElement>(`[data-testid="panel-asks"] [data-stop-id="${stopId}"]`)
/** One option row of an open ask, by the option's id. */
const optionOf = (stopId: string, optionId: string) => askCard(stopId)?.querySelector<HTMLButtonElement>(`[data-option-id="${optionId}"]`)

async function click(element: HTMLElement) {
	await act(async () => {
		element.click()
	})
}

/** Types into a React-controlled field the way a person does (native setter + input event). */
async function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
	const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
	await act(async () => {
		setter?.call(input, value)
		input.dispatchEvent(new Event('input', { bubbles: true }))
	})
}

beforeAll(async () => {
	configureClient({ 'typescript-cloud': ORIGIN })
	await i18n.changeLanguage('pt')
})

afterAll(() => {
	// Unset only our own key — other suites keep their configuration.
	configureClient({ 'typescript-cloud': '' })
	// And hand the next suite the address happy-dom started with.
	setURL('about:blank')
})

beforeEach(() => {
	sent = []
	routes = {}
	usePanelActionStore.setState({ last: undefined })
	fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
		fetchStub(async (input, init) => answer(input instanceof Request ? input : new Request(String(input), init))),
	)
})

afterEach(async () => {
	await act(async () => {
		root?.unmount()
		useDialogStore.setState({ content: null, open: false })
		await new Promise(resolve => setTimeout(resolve, 10))
	})
	host?.remove()
	document.body.innerHTML = ''
	root = null
	host = null
	fetchSpy.mockRestore()
})

describe('PanelApp — the cloud panel', () => {
	it('shows the six columns by live state, and a card says its open decision (from the board`s openAsks)', async () => {
		await mount()
		await waitFor(() => all('[data-column]').length === 6)
		const columns = all('[data-column]').map(column => column.dataset.column)
		expect(columns).toEqual(['queued', 'working', 'needsYou', 'waiting', 'stalled', 'done'])
		const needsYou = all('[data-column="needsYou"] [data-testid="panel-task-card"]')
		expect(needsYou.map(card => card.getAttribute('href'))).toEqual(['#APP-12', '#APP-10'])
		expect(needsYou[0]?.textContent).toContain(i18n.t('task.cardMeta.askCode', { code: 'D1', question: 'publico agora ou no fim do dia?' }))
		expect(all('[data-column="working"]')[0]?.textContent).toContain(i18n.t('task.cardMeta.artifacts', { count: 2 }))
		expect(all('[data-column="stalled"]')[0]?.textContent).toContain(i18n.t('task.cardMeta.escalated'))
		expect(document.title).toBe(i18n.t('panel.title', { group: 'Aurora Labs' }))
	})

	it('N9 — no loops, no strip: the board goes straight from the header to the columns', async () => {
		await mount()
		await waitFor(() => all('[data-column]').length === 6)
		expect(document.querySelector('[data-testid="panel-loops"]')).toBeNull()
	})

	it('N9 — the loops strip counts active and paused, pills each card and lists active first, then by next run', async () => {
		routes.board = { status: 200, body: PANEL_BOARD_LOOPS }
		await mount()
		const strip = await waitFor(() => document.querySelector<HTMLElement>('[data-testid="panel-loops"]'))
		expect(strip.querySelector('h2')?.textContent).toBe(
			`${i18n.t('panel.loops.title', { count: 2 })} ${i18n.t('panel.loops.paused', { count: 1 })}`,
		)
		const cards = all('[data-testid="panel-loop"]')
		expect(cards.map(card => card.dataset.enabled)).toEqual(['true', 'true', 'false'])
		expect(cards.map(card => card.querySelector('[data-slot="status-pill"]')?.textContent)).toEqual([
			i18n.t('panel.loops.active'),
			i18n.t('panel.loops.active'),
			i18n.t('panel.loops.pausedPill'),
		])
		expect(cards.map(card => card.querySelector('span')?.textContent)).toEqual([
			'Resumo do dia no grupo',
			'Conferir pedidos travados no checkout',
			'Relatório de vendas da semana',
		])
		// Each card says its cadence with the next run (fixtures: every day at 13:00, next today; every 2 h, next today 15:20).
		expect(cards[0]?.textContent).toContain(
			i18n.t('panel.loops.next', {
				cadence: i18n.t('panel.loops.everyDay', { time: '13:00' }),
				when: i18n.t('panel.loops.today', { time: '13:00' }),
			}),
		)
		expect(cards[1]?.textContent).toContain(
			i18n.t('panel.loops.next', {
				cadence: i18n.t('panel.loops.everyHours', { hours: 2 }),
				when: i18n.t('panel.loops.today', { time: '15:20' }),
			}),
		)
		expect(cards[0]?.textContent).toContain(i18n.t('panel.loops.last', { when: i18n.t('panel.loops.yesterday', { time: '13:00' }) }))
		expect(cards[2]?.textContent).toContain(i18n.t('panel.loops.pausedHint'))
		expect(cards[0]?.textContent).not.toContain(i18n.t('panel.loops.pausedHint'))
		// The board keeps its columns under the strip.
		expect(all('[data-column]').length).toBe(6)
	})

	it('opens the task the hash names (#APP-12) and closing it clears the hash', async () => {
		await mount('#APP-12')
		const conversation = await waitFor(() => document.querySelector('[data-testid="task-conversation"]'))
		expect(conversation.textContent).toContain('o botão de cupom some no iPhone SE')
		expect(document.querySelector('h1')?.textContent).toContain('Aurora Labs')
		expect(all('h1').some(h => h.textContent === 'Botão de cupom some no iPhone SE')).toBe(true)
		expect(document.querySelector('[data-testid="panel-artifacts"]')?.textContent).toContain(i18n.t('task.artifactsCount', { count: 4 }))

		// Owner, 27/11: the task screen carries no "Você"/"Sair" — only the way back.
		expect(buttonWithText(i18n.t('panel.identity.forget'))).toBeUndefined()
		expect(document.body.textContent).not.toContain(i18n.t('panel.identity.you', { name: 'Ana' }))
		const back = await waitFor(() => buttonWithText(i18n.t('panel.task.back')))
		await click(back)
		expect(window.location.hash).toBe('')
		await waitFor(() => all('[data-column]').length === 6)
	})

	// Spec 2026-11-30 §6: an artifact opens by its signed link while it holds — and never by a dead one.
	it('an artifact with a valid link opens it in a new tab (the image as its thumbnail); an expired or missing one says why', async () => {
		await mount('#APP-12')
		await waitFor(() => all('[data-testid="panel-artifact"]').length === 4)
		const tile = (name: string) => all('[data-testid="panel-artifact"]').find(el => el.textContent?.includes(name))

		// The screenshot: the whole tile is a link to the signed URL, without a referrer, and shows the image itself.
		const image = tile('cupom-iphone-se.png')?.querySelector('a')
		expect(image?.getAttribute('href')).toBe(ARTIFACT_IMAGE_URL)
		expect(image?.getAttribute('target')).toBe('_blank')
		expect(image?.getAttribute('rel')).toContain('noreferrer')
		expect(image?.querySelector('img')?.getAttribute('src')).toBe(ARTIFACT_IMAGE_URL)
		// The preview: a LINK opens its own URL (no expiry).
		expect(tile('Prévia — fix/cupom-se')?.querySelector('a')?.getAttribute('href')).toBe(ARTIFACT_LINK_URL)

		// The video's link expired: no link, no player — the tile says why.
		const expired = tile('repro-se.mp4')
		expect(expired?.querySelector('a, video')).toBeNull()
		expect(expired?.textContent).toContain(i18n.t('panel.task.artifactLink.expired'))
		// The diff came with no link at all.
		const missing = tile('fix-cupom-se.diff')
		expect(missing?.querySelector('a')).toBeNull()
		expect(missing?.textContent).toContain(i18n.t('panel.task.artifactLink.unavailable'))

		// The conversation's chips follow the same links: the image opens, the expired video does not.
		const chip = (name: string) => all('[data-testid="task-artifact"]').find(el => el.textContent?.includes(name))
		expect(chip('cupom-iphone-se.png')?.tagName).toBe('A')
		expect(chip('cupom-iphone-se.png')?.getAttribute('href')).toBe(ARTIFACT_IMAGE_URL)
		expect(chip('repro-se.mp4')?.tagName).toBe('DIV')
		expect(chip('repro-se.mp4')?.hasAttribute('href')).toBe(false)
	})

	it('answering the decision POSTs the exact ANSWER_ASK body, then says the request was sent', async () => {
		await mount('#APP-12')
		const option = await waitFor(() => {
			const button = optionOf(STOP_D1, 'now')
			return button && !button.hasAttribute('disabled') ? button : undefined
		})
		await click(option)
		const post = await waitFor(() => sent.find(request => request.method === 'POST' && request.path === `${BASE}/actions`))
		expect(post.body).toEqual({ kind: 'ANSWER_ASK', issueId: ISSUE_APP12, stopId: STOP_D1, answer: { kind: 'OPTION', optionId: 'now' } })
		const status = await waitFor(() => document.querySelector('[data-testid="panel-action-status"]'))
		await waitFor(() => status.textContent === i18n.t('panel.action.sent'))
	})

	it('a decision that needs a releaser is shown locked to a member who may not release', async () => {
		routes.me = PANEL_ME_MEMBER
		await mount('#APP-12')
		// The task screen has no identity chip any more (owner, 27/11): wait for the locked option itself — it is
		// locked only once the member (who may not release) has loaded.
		const option = await waitFor(() => {
			const button = optionOf(STOP_D1, 'now')
			return button?.hasAttribute('disabled') ? button : undefined
		})
		expect(askCard(STOP_D1)?.textContent).toContain(i18n.t('session.ask.releaseRequired'))
		// "Outro" locks with the options: the cloud would refuse free text from someone who may not release.
		expect(askCard(STOP_D1)?.querySelector('textarea')?.disabled).toBe(true)
		await click(option)
		expect(sent.some(request => request.method === 'POST')).toBe(false)
	})

	// N11 — perguntas com recomendada (30/11): the open questions pinned on top of the task, each answerable here.
	it('pins "Esperando resposta (n)" above the conversation: numbered cards, ⭐ on the recommended option, the notes by kind', async () => {
		routes.issue = PANEL_ISSUE_APP12_ASKS
		await mount('#APP-12')
		const block = await waitFor(() => document.querySelector<HTMLElement>('[data-testid="panel-asks"]'))
		await waitFor(() => askCard(STOP_D2))
		expect(block.textContent).toContain(i18n.t('panel.asks.title', { count: 2 }))
		expect(block.textContent).toContain(i18n.t('panel.asks.hint'))
		// Above the conversation, which keeps only the line that says each was asked — never a second card.
		const conversation = document.querySelector('[data-testid="task-conversation"]')
		expect(conversation && block.compareDocumentPosition(conversation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		expect(conversation?.querySelector('[data-testid="task-ask"]')).toBeNull()

		// Two open: each card says its number and its kind.
		const question = askCard(STOP_Q1)
		const decision = askCard(STOP_D2)
		expect(question?.querySelector('header')?.textContent).toContain(i18n.t('panel.asks.number', { n: 1 }))
		expect(question?.querySelector('header')?.textContent).toContain(i18n.t('panel.asks.kind.question'))
		expect(decision?.querySelector('header')?.textContent).toContain(i18n.t('panel.asks.number', { n: 2 }))
		expect(decision?.querySelector('header')?.textContent).toContain(i18n.t('panel.asks.kind.blocked'))

		// The options as `A) label`; ⭐ only on the one `defaultOptionId` names, and none on the blocked decision.
		expect(optionOf(STOP_Q1, 'A')?.textContent).toContain(i18n.t('panel.asks.option', { letter: 'A', label: 'Publicar agora' }))
		expect(optionOf(STOP_Q1, 'A')?.textContent).toContain(i18n.t('panel.asks.recommended'))
		expect(optionOf(STOP_Q1, 'B')?.textContent).not.toContain(i18n.t('panel.asks.recommended'))
		expect(all('[data-testid="panel-asks"] [data-recommended]').map(row => row.dataset.optionId)).toEqual(['A'])
		expect(decision?.textContent).not.toContain(i18n.t('panel.asks.recommended'))
		// Rows, not chips: a long label wraps — the primitive's no-wrap, fixed-height chip classes are merged away.
		expect(optionOf(STOP_Q1, 'A')?.className).not.toContain('whitespace-nowrap')
		expect(optionOf(STOP_Q1, 'A')?.className).toContain('w-full')

		// The notes: the deadline and the ⭐ choice on the question; stopped-until-answered on the decision.
		expect(question?.textContent).toContain(
			i18n.t('panel.asks.goesOnAt', {
				time: formatTimeOfDay(ASK_DUE_AT, 'pt-BR'),
				choice: i18n.t('panel.asks.choiceOption', { letter: 'A' }),
			}),
		)
		expect(decision?.textContent).toContain(i18n.t('panel.asks.blocked'))
		expect(decision?.textContent).not.toContain(i18n.t('session.ask.releaseRequired'))
		// "Outro" under both — options or not.
		expect(question?.querySelector('textarea')?.placeholder).toBe(i18n.t('panel.asks.other'))
		expect(decision?.querySelector('textarea')?.placeholder).toBe(i18n.t('panel.asks.other'))
	})

	it('with a single open ask the card carries no number', async () => {
		await mount('#APP-12')
		const card = await waitFor(() => askCard(STOP_D1))
		expect(card.querySelector('header')?.textContent).not.toContain(i18n.t('panel.asks.number', { n: 1 }))
		expect(document.querySelector('[data-testid="panel-asks"]')?.textContent).toContain(i18n.t('panel.asks.title', { count: 1 }))
	})

	it('clicking an option POSTs the OPTION answer for that ask', async () => {
		routes.issue = PANEL_ISSUE_APP12_ASKS
		routes.me = PANEL_ME_MEMBER
		await mount('#APP-12')
		const option = await waitFor(() => {
			const button = optionOf(STOP_D2, 'C')
			return button && !button.hasAttribute('disabled') ? button : undefined
		})
		await click(option)
		const post = await waitFor(() => sent.find(request => request.method === 'POST' && request.path === `${BASE}/actions`))
		expect(post.body).toEqual({ kind: 'ANSWER_ASK', issueId: ISSUE_APP12, stopId: STOP_D2, answer: { kind: 'OPTION', optionId: 'C' } })
	})

	it('"Outro" on an ask that HAS options POSTs the TEXT answer, then says the request was sent', async () => {
		routes.issue = PANEL_ISSUE_APP12_ASKS
		await mount('#APP-12')
		const field = await waitFor(() => {
			const textarea = askCard(STOP_Q1)?.querySelector('textarea')
			return textarea && !textarea.disabled ? textarea : undefined
		})
		await typeInto(field, 'Publica só amanhã cedo')
		const send = await waitFor(() => {
			const button = askCard(STOP_Q1)?.querySelector<HTMLButtonElement>('button[type="submit"]')
			return button && !button.disabled ? button : undefined
		})
		await click(send)
		const post = await waitFor(() => sent.find(request => request.method === 'POST' && request.path === `${BASE}/actions`))
		expect(post.body).toEqual({
			kind: 'ANSWER_ASK',
			issueId: ISSUE_APP12,
			stopId: STOP_Q1,
			answer: { kind: 'TEXT', text: 'Publica só amanhã cedo' },
		})
		const status = await waitFor(() => document.querySelector('[data-testid="panel-action-status"]'))
		await waitFor(() => status.textContent === i18n.t('panel.action.sent'))
	})

	it('a visitor who has not identified reads the questions, locked, and is offered "Identificar-me"', async () => {
		routes.issue = PANEL_ISSUE_APP12_ASKS
		routes.me = PANEL_ME_NOBODY
		await mount('#APP-12')
		await waitFor(() => buttonWithText(i18n.t('panel.identity.identify')))
		const option = await waitFor(() => optionOf(STOP_Q1, 'A'))
		expect(option.disabled).toBe(true)
		expect(askCard(STOP_Q1)?.querySelector('textarea')?.disabled).toBe(true)
		expect(askCard(STOP_Q1)?.textContent).toContain('A prévia está pronta.')
		await click(option)
		expect(sent.some(request => request.method === 'POST')).toBe(false)
	})

	it('identifying posts /identify with the chosen name, then /verify with the code', async () => {
		routes.me = PANEL_ME_NOBODY
		await mount()
		const identify = await waitFor(() => buttonWithText(i18n.t('panel.identity.identify')))
		await click(identify)
		const send = await waitFor(() => buttonWithText(i18n.t('panel.identify.send')))
		await click(send)
		const identifyPost = await waitFor(() => sent.find(request => request.path === `${BASE}/identify`))
		expect(identifyPost.body).toEqual({ memberId: 'member-ana' })

		const code = await waitFor(() =>
			document.querySelector<HTMLInputElement>('[data-testid="panel-identify"] input[autocomplete="one-time-code"]'),
		)
		expect(document.querySelector('[data-testid="panel-identify"]')?.textContent).toContain(
			i18n.t('panel.identify.sent', { name: 'Ana Ribeiro' }),
		)
		await typeInto(code, '48 12 35')
		const confirm = await waitFor(() => {
			const button = buttonWithText(i18n.t('panel.identify.confirm'))
			return button && !button.hasAttribute('disabled') ? button : undefined
		})
		await click(confirm)
		const verifyPost = await waitFor(() => sent.find(request => request.path === `${BASE}/verify`))
		expect(verifyPost.body).toEqual({ memberId: 'member-ana', code: '481235' })
	})

	it('opens the batch dialog on #L-31, with each item`s destination from the catalog', async () => {
		await mount('#L-31')
		const dialog = await waitFor(() => document.querySelector('[data-testid="panel-batch"]'))
		expect(dialog.textContent).toContain(i18n.t('panel.batch.title', { code: 'L-31' }))
		expect(dialog.textContent).toContain(i18n.t('enums.BatchStatus.INCOMPLETE'))
		expect(dialog.textContent).toContain(
			i18n.t('panel.batch.item', { n: 1, destination: i18n.t('enums.BatchItemDestinationKind.NEW_ISSUE') }),
		)
		expect(dialog.textContent).toContain('fora do escopo deste grupo')
		expect(dialog.textContent).toContain(i18n.t('panel.batch.item', { n: 4, destination: i18n.t('panel.batch.noDestination') }))
	})

	it('painel por pessoa — the board header offers the person’s groups (2+), the current one chosen, asked only after /me', async () => {
		routes.groups = PANEL_GROUPS
		await mount()
		const switcher = await waitFor(() => document.querySelector<HTMLElement>('[data-testid="panel-group-switcher"]'))
		expect(switcher.getAttribute('aria-label')).toBe(i18n.t('panel.groups.label'))
		expect(switcher.textContent).toContain('Aurora Labs')
		const me = sent.findIndex(request => request.path === `${BASE}/me`)
		const groups = sent.findIndex(request => request.path === `${BASE}/groups`)
		expect(me).toBeGreaterThanOrEqual(0)
		expect(groups).toBeGreaterThan(me)
	})

	it('painel por pessoa — no switcher with a single group, and the list is never asked for a device that is nobody', async () => {
		routes.groups = PANEL_GROUPS_ONE
		await mount()
		await waitFor(() => document.querySelector('[data-testid="panel-identity"]'))
		await waitFor(() => sent.some(request => request.path === `${BASE}/groups`))
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 40))
		})
		expect(document.querySelector('[data-testid="panel-group-switcher"]')).toBeNull()
		await act(async () => {
			root?.unmount()
		})
		host?.remove()

		sent = []
		routes = { me: PANEL_ME_NOBODY, groups: PANEL_GROUPS }
		await mount()
		await waitFor(() => buttonWithText(i18n.t('panel.identity.identify')))
		expect(sent.some(request => request.path === `${BASE}/groups`)).toBe(false)
		expect(document.querySelector('[data-testid="panel-group-switcher"]')).toBeNull()
	})

	it('an invalid link (the board answers 404) shows only that', async () => {
		routes.board = { status: 404, body: { code: 'PANEL_NOT_FOUND' } }
		await mount()
		const invalid = await waitFor(() => document.querySelector('[data-testid="panel-invalid-link"]'))
		expect(invalid.textContent).toContain(i18n.t('panel.invalidLink.title'))
		expect(document.querySelector('[data-column]')).toBeNull()
	})
})
