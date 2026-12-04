import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { eq } from 'drizzle-orm'
import { PgDatabaseDriver } from '@codm/core-typescript'
import { panelGroups } from '@codm/contracts/db/pg'
import { DayOfWeek, LoopScheduleKind } from '@codm/contracts-typescript/wire/enums'
import { TestBed } from '@test/support'
import type { PanelLoop } from '../services/PanelIdentityStore'
import { SyncPanel } from './SyncPanel'
import { SyncPanelRoster } from './SyncPanelRoster'
import { GetPanelBoard } from './GetPanelBoard'

const OWNER = '019e4d24-6524-7041-9e1c-8108180cde10'
const OTHER_OWNER = '019e4d24-6524-7041-9e1c-8108180cde11'
const GROUP = '019e4d24-6524-7041-9e1c-8108180cde20'

const DAILY: PanelLoop = {
	loopId: '019e4d24-6524-7041-9e1c-8108180cde60',
	title: 'Resumo do dia no grupo',
	schedule: { kind: LoopScheduleKind.DAILY, timeOfDay: '13:00', weekdays: Object.values(DayOfWeek), timezone: 'America/Sao_Paulo' },
	enabled: true,
	nextRunAt: '2026-12-04T16:00:00.000Z',
	lastFiredAt: '2026-12-03T16:00:00.000Z',
}
const INTERVAL: PanelLoop = {
	loopId: '019e4d24-6524-7041-9e1c-8108180cde61',
	title: 'Conferir pedidos travados',
	schedule: { kind: LoopScheduleKind.INTERVAL, everyMinutes: 120 },
	enabled: false,
}

/**
 * LOOPS ON THE PANEL (N9 — `.specs/2026-12-04-loops-no-painel-design.md`) against a real Postgres (PGlite).
 *
 * What must hold: the roster's loops land on the board; a roster WITHOUT `loops` (a daemon before N9) keeps what
 * was stored, while `[]` clears it; a stored row that no longer parses is dropped and the board still answers; and
 * another owner's roster cannot write loops into this group.
 */
describe('panel — the loops a roster reports', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: OWNER, db: 'pg' })
	})
	beforeEach(async () => {
		await testBed.reset()
	})
	afterAll(async () => {
		await testBed.destroy()
	})

	const tokenOf = async () => {
		const { groups } = await testBed
			.resolve(SyncPanel)
			.execute({ ownerId: OWNER, groups: [{ threadId: GROUP, name: 'Equipe' }], issues: [] })
		return groups[0]?.token ?? ''
	}
	const roster = (loops: PanelLoop[] | undefined, ownerId = OWNER) =>
		testBed.resolve(SyncPanelRoster).execute({
			ownerId,
			groups: [{ threadId: GROUP, members: [], ...(loops !== undefined && { loops }) }],
		})
	const boardLoops = async (token: string) => (await testBed.resolve(GetPanelBoard).execute({ token })).loops

	it('a group nobody reported loops for answers an empty list', async () => {
		expect(await boardLoops(await tokenOf())).toEqual([])
	})

	it('the loops a roster carries are stored and read back on the board', async () => {
		const token = await tokenOf()
		await roster([DAILY, INTERVAL])
		expect(await boardLoops(token)).toEqual([DAILY, INTERVAL])
	})

	it('a roster WITHOUT loops keeps the stored ones; an empty list clears them', async () => {
		const token = await tokenOf()
		await roster([DAILY, INTERVAL])
		await roster(undefined)
		expect(await boardLoops(token)).toEqual([DAILY, INTERVAL])
		await roster([INTERVAL])
		expect(await boardLoops(token)).toEqual([INTERVAL])
		await roster([])
		expect(await boardLoops(token)).toEqual([])
	})

	it('a stored loop that no longer parses is dropped; the rest of the board still answers', async () => {
		const token = await tokenOf()
		await testBed
			.resolve(PgDatabaseDriver)
			.db.update(panelGroups)
			.set({ loops: [DAILY, { loopId: 'not-a-uuid', title: '', schedule: { kind: 'WEEKLY' }, enabled: 'yes' }, INTERVAL] })
			.where(eq(panelGroups.threadId, GROUP))
		const board = await testBed.resolve(GetPanelBoard).execute({ token })
		expect(board.loops).toEqual([DAILY, INTERVAL])
		expect(board.group.name).toBe('Equipe')
	})

	it("another owner's roster cannot write loops into this group", async () => {
		const token = await tokenOf()
		await roster([DAILY])
		await roster([INTERVAL], OTHER_OWNER)
		await roster([], OTHER_OWNER)
		expect(await boardLoops(token)).toEqual([DAILY])
	})
})
