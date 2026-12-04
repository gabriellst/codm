import { useEffect, useState } from 'react'
import type { Decorator, Meta, StoryObj } from '@storybook/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
	getPanelBoardQueryOptions,
	getPanelIdentityQueryOptions,
	getPanelIssueQueryOptions,
	listPanelGroupsQueryOptions,
	listPanelMembersQueryOptions,
	type GetPanelBoardQueryResponse,
	type GetPanelIdentityQueryResponse,
	type GetPanelIssueQueryResponse,
	type ListPanelGroupsQueryResponse,
} from '@codm/client-typescript/typescript-cloud'
import { mockQuery } from '@/storybook'
import { useDialogStore } from '@/stores/useDialogStore'
import { IdentifyDialog } from './IdentifyDialog'
import { PanelApp } from './PanelApp'
import {
	ISSUE_APP12,
	PANEL_BOARD,
	PANEL_BOARD_LOOPS,
	PANEL_GROUPS,
	PANEL_GROUPS_ONE,
	PANEL_ISSUE_APP12,
	PANEL_ISSUE_APP12_ASKS,
	PANEL_ME_NOBODY,
	PANEL_ME_RELEASER,
	PANEL_MEMBERS,
	PANEL_TOKEN,
} from './panelFixtures'

/**
 * The cloud panel, for visual review against the pen (`design/proposals/2026-11-24-tarefa-e-painel/` — N6, N7,
 * N5, N2, N4). SÓ-VISUAL: MSW answers the panel's endpoints in the Storybook browser (it does not intercept under
 * bun); the behaviour is proven by `PanelApp.test.tsx`. Phone stories are meant to be seen at 390 px wide — the
 * layout follows the iframe's width (`md` is the cut).
 */

interface PanelParameters {
	/** What the address names when the story opens (`APP-12`, `L-31`) — empty for the board. */
	hash?: string
	/** Opens "Identificar-me" on mount. */
	identify?: boolean
}

/** No app chrome: a fresh cache per story, the hash the story names, and an empty dialog host. */
const withPanel: Decorator = (Story, context) => {
	const panel = (context.parameters.panel ?? {}) as PanelParameters
	const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
	const hash = panel.hash ? `#${panel.hash}` : ''
	if (window.location.hash !== hash)
		window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${hash}`)
	useEffect(() => {
		const { show, hide } = useDialogStore.getState()
		if (panel.identify) show(<IdentifyDialog />)
		return () => hide()
	}, [panel.identify])
	return (
		<QueryClientProvider client={client}>
			<div className="h-dvh bg-background text-foreground">
				<Story />
			</div>
		</QueryClientProvider>
	)
}

const handlers = (
	me: GetPanelIdentityQueryResponse,
	groups: ListPanelGroupsQueryResponse = PANEL_GROUPS_ONE,
	issue: GetPanelIssueQueryResponse = PANEL_ISSUE_APP12,
	board: GetPanelBoardQueryResponse = PANEL_BOARD,
) => [
	mockQuery(getPanelBoardQueryOptions(PANEL_TOKEN), board),
	mockQuery(getPanelIssueQueryOptions(PANEL_TOKEN, ISSUE_APP12), issue),
	mockQuery(getPanelIdentityQueryOptions(PANEL_TOKEN), me),
	mockQuery(listPanelMembersQueryOptions(PANEL_TOKEN), PANEL_MEMBERS),
	mockQuery(listPanelGroupsQueryOptions(PANEL_TOKEN), groups),
]

const meta = {
	title: 'Panel/PanelApp',
	component: PanelApp,
	args: { token: PANEL_TOKEN },
	decorators: [withPanel],
	parameters: { layout: 'fullscreen', msw: { handlers: handlers(PANEL_ME_RELEASER) } },
} satisfies Meta<typeof PanelApp>
export default meta

type Story = StoryObj<typeof meta>

/** N6 — the kanban on a wide screen: six columns, "Precisa de você" emphasized, health and batch in the header. */
export const BoardWide: Story = {}

/** Painel por pessoa — the board of someone on three groups: the group switcher beside "Você · Ana", top right. */
export const BoardWideGroups: Story = {
	parameters: { msw: { handlers: handlers(PANEL_ME_RELEASER, PANEL_GROUPS) } },
}

/** Painel por pessoa — the same on a phone: the switcher wraps with the identity chip under the title. */
export const BoardPhoneGroups: Story = {
	parameters: { msw: { handlers: handlers(PANEL_ME_RELEASER, PANEL_GROUPS) } },
	globals: { viewport: { value: 'mobile2', isRotated: false } },
}

/** N7 — the same board on a phone (390 px): column tabs over a snap strip. */
export const BoardPhone: Story = {
	globals: { viewport: { value: 'mobile2', isRotated: false } },
}

/** N9 — the group's loops between the header and the columns: "Loops ativos (2) · 1 pausado", one card each, in a row. */
export const BoardWideLoops: Story = {
	parameters: { msw: { handlers: handlers(PANEL_ME_RELEASER, PANEL_GROUPS_ONE, PANEL_ISSUE_APP12, PANEL_BOARD_LOOPS) } },
}

/** N9 on a phone (390 px): the three loop cards stack in a short list above the column tabs. */
export const BoardPhoneLoops: Story = {
	parameters: { msw: { handlers: handlers(PANEL_ME_RELEASER, PANEL_GROUPS_ONE, PANEL_ISSUE_APP12, PANEL_BOARD_LOOPS) } },
	globals: { viewport: { value: 'mobile2', isRotated: false } },
}

/** N5 + N11 — one task on a wide screen: the task list, ONE open decision pinned on top ("Esperando resposta (1)", no
 *  number, locked copy for who may release, "Outro" under the options), the conversation, artifacts and details. */
export const TaskWide: Story = {
	parameters: { panel: { hash: 'APP-12' } satisfies PanelParameters },
}

/** N2 + N11 — the task on a phone: header, Conversa / Artefatos tabs, the pinned decision card, the steer field. */
export const TaskPhone: Story = {
	parameters: { panel: { hash: 'APP-12' } satisfies PanelParameters },
	globals: { viewport: { value: 'mobile2', isRotated: false } },
}

/** N11 — two open questions: numbered 1 and 2, ⭐ on the recommended option with its deadline, the second 🔒 blocked. */
export const TaskWideTwoAsks: Story = {
	parameters: {
		panel: { hash: 'APP-12' } satisfies PanelParameters,
		msw: { handlers: handlers(PANEL_ME_RELEASER, PANEL_GROUPS_ONE, PANEL_ISSUE_APP12_ASKS) },
	},
}

/** N11 on a phone (390 px): the two questions stack under the task header, rows full width, "Outro" under each. */
export const TaskPhoneTwoAsks: Story = {
	parameters: {
		panel: { hash: 'APP-12' } satisfies PanelParameters,
		msw: { handlers: handlers(PANEL_ME_RELEASER, PANEL_GROUPS_ONE, PANEL_ISSUE_APP12_ASKS) },
	},
	globals: { viewport: { value: 'mobile2', isRotated: false } },
}

/** N11 for a visitor who has not identified: the questions read-only, "Identificar-me" at the foot. */
export const TaskTwoAsksNobody: Story = {
	parameters: {
		panel: { hash: 'APP-12' } satisfies PanelParameters,
		msw: { handlers: handlers(PANEL_ME_NOBODY, PANEL_GROUPS_ONE, PANEL_ISSUE_APP12_ASKS) },
	},
	globals: { viewport: { value: 'mobile2', isRotated: false } },
}

/** N4 — "Identificar-me", for a device nobody identified on yet. */
export const Identify: Story = {
	parameters: { panel: { identify: true } satisfies PanelParameters, msw: { handlers: handlers(PANEL_ME_NOBODY) } },
	globals: { viewport: { value: 'mobile2', isRotated: false } },
}
