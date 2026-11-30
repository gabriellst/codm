import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { eq } from 'drizzle-orm'
import { PgDatabaseDriver } from '@codm/core-typescript'
import { panelCodeRequests } from '@codm/contracts/db/pg'
import { TestBed } from '@test/support'
import { SyncPanel } from './SyncPanel'
import { SyncPanelRoster } from './SyncPanelRoster'
import { ListPanelMembers } from './ListPanelMembers'
import { RequestPanelCode } from './RequestPanelCode'
import { VerifyPanelCode } from './VerifyPanelCode'
import { GetPanelIdentity } from './GetPanelIdentity'
import { ForgetPanelDevice } from './ForgetPanelDevice'
import { RotatePanelLink } from './RotatePanelLink'
import { ListPanelGroups } from './ListPanelGroups'

const OWNER = '019e4d24-6524-7041-9e1c-8108180cde10'
const OTHER_OWNER = '019e4d24-6524-7041-9e1c-8108180cde11'
const GROUP = '019e4d24-6524-7041-9e1c-8108180cde20'
const OTHER_GROUP = '019e4d24-6524-7041-9e1c-8108180cde21'

const ANA = { memberId: 'm-ana-aaaaaaaaaaaaaaaaaa', name: 'Ana', canRelease: true }
const BETO = { memberId: 'm-beto-bbbbbbbbbbbbbbbbb', name: 'Beto', canRelease: false }

const refused = (promise: Promise<unknown>) =>
	promise.then(
		() => undefined,
		(error: unknown) => (error as { name?: string }).name,
	)

/**
 * WHO IS THIS DEVICE (fase 2, item 6a) against a real Postgres (PGlite).
 *
 * What must hold: the roster the daemon pushes is what the panel lists (names only, and only into the
 * caller's own groups); a code request reaches the daemon ONCE, with the code minted at that moment and
 * only its hash kept; the right code opens a device session, a wrong one spends a try, an expired/used/
 * exhausted one is refused; requests are rate-limited per member; rotating the link kills sessions; a
 * token of another group sees and verifies nothing of this one.
 */
describe('panel — identifying a person by a WhatsApp code', () => {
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

	/** Create the group's link (board sync) and push its roster; returns the link token. */
	const groupWithRoster = async (threadId = GROUP, members = [ANA, BETO], ownerId = OWNER) => {
		const { groups } = await testBed.resolve(SyncPanel).execute({ ownerId, groups: [{ threadId, name: 'Equipe' }], issues: [] })
		await testBed.resolve(SyncPanelRoster).execute({ ownerId, groups: [{ threadId, members }] })
		return groups[0]?.token ?? ''
	}
	const pull = (ownerId = OWNER) => testBed.resolve(SyncPanelRoster).execute({ ownerId, groups: [] })
	/** Ask for a code and let the daemon pull it; returns the plain code the DM would carry. */
	const codeFor = async (token: string, memberId: string) => {
		await testBed.resolve(RequestPanelCode).execute({ token, memberId })
		const { deliveries } = await pull()
		return deliveries.find(delivery => delivery.memberId === memberId)?.code ?? ''
	}
	const rows = () => testBed.resolve(PgDatabaseDriver).db.select().from(panelCodeRequests)
	const age = async (patch: Partial<typeof panelCodeRequests.$inferInsert>) => {
		const db = testBed.resolve(PgDatabaseDriver).db
		for (const row of await rows()) await db.update(panelCodeRequests).set(patch).where(eq(panelCodeRequests.id, row.id))
	}

	it('lists the roster the daemon pushed — names only — and never into a group of another owner', async () => {
		const token = await groupWithRoster()
		expect((await testBed.resolve(ListPanelMembers).execute({ token })).members).toEqual([
			{ memberId: ANA.memberId, name: 'Ana' },
			{ memberId: BETO.memberId, name: 'Beto' },
		])

		await testBed.resolve(SyncPanelRoster).execute({ ownerId: OTHER_OWNER, groups: [{ threadId: GROUP, members: [] }] })
		expect((await testBed.resolve(ListPanelMembers).execute({ token })).members).toHaveLength(2)
		expect(await refused(testBed.resolve(ListPanelMembers).execute({ token: 'x'.repeat(43) }))).toBe('PANEL_NOT_FOUND')
	})

	it('a request reaches the daemon once, with a fresh 6-digit code whose plain value is never stored', async () => {
		const token = await groupWithRoster()
		await testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId })

		const first = await pull()
		expect(first.deliveries).toEqual([
			{ requestId: expect.any(String), threadId: GROUP, memberId: ANA.memberId, code: expect.stringMatching(/^\d{6}$/) },
		])
		expect((await pull()).deliveries).toEqual([])
		// Another owner's pull never sees it.
		expect((await pull(OTHER_OWNER)).deliveries).toEqual([])

		const [row] = await rows()
		expect(row?.codeHash).toBeString()
		expect(JSON.stringify(row)).not.toContain(first.deliveries[0]?.code ?? 'never')
		expect(row?.expiresAt && row.issuedAt && row.expiresAt.getTime() - row.issuedAt.getTime()).toBe(10 * 60 * 1000)
	})

	it('the right code opens a device session that says who it is; forget ends it', async () => {
		const token = await groupWithRoster()
		const code = await codeFor(token, ANA.memberId)

		const verified = await testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code })
		expect(verified.member).toEqual(ANA)
		expect(verified.deviceToken.length).toBeGreaterThanOrEqual(40)

		expect((await testBed.resolve(GetPanelIdentity).execute({ token, deviceToken: verified.deviceToken })).member).toEqual(ANA)
		expect((await testBed.resolve(GetPanelIdentity).execute({ token })).member).toBeUndefined()

		// Used once — the same code cannot open a second device.
		expect(await refused(testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code }))).toBe('PANEL_CODE_EXPIRED')

		await testBed.resolve(ForgetPanelDevice).execute({ token, deviceToken: verified.deviceToken })
		expect((await testBed.resolve(GetPanelIdentity).execute({ token, deviceToken: verified.deviceToken })).member).toBeUndefined()
	})

	it('a wrong code spends a try (and the try sticks); five wrong tries lock the code even for the right one', async () => {
		const token = await groupWithRoster()
		const code = await codeFor(token, ANA.memberId)
		const wrong = code === '000000' ? '111111' : '000000'

		expect(await refused(testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code: wrong }))).toBe(
			'PANEL_CODE_INVALID',
		)
		expect((await rows())[0]?.attempts).toBe(1)
		for (let i = 0; i < 4; i++) await refused(testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code: wrong }))
		expect(await refused(testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code }))).toBe(
			'PANEL_CODE_ATTEMPTS_EXCEEDED',
		)
	})

	it('an expired code is refused; no code delivered yet is just invalid', async () => {
		const token = await groupWithRoster()
		expect(await refused(testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code: '123456' }))).toBe(
			'PANEL_CODE_INVALID',
		)
		const code = await codeFor(token, ANA.memberId)
		await age({ expiresAt: new Date(Date.now() - 1000) })
		expect(await refused(testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code }))).toBe('PANEL_CODE_EXPIRED')
	})

	it('code requests are limited per member — one a minute, five an hour — and only for members on the roster', async () => {
		const token = await groupWithRoster()
		await testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId })
		expect(await refused(testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId }))).toBe('PANEL_CODE_RATE_LIMITED')
		// Beto is a different member: his own budget.
		await testBed.resolve(RequestPanelCode).execute({ token, memberId: BETO.memberId })

		for (let i = 0; i < 4; i++) {
			await age({ requestedAt: new Date(Date.now() - (i + 2) * 61 * 1000) })
			await testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId })
		}
		await age({ requestedAt: new Date(Date.now() - 2 * 60 * 1000) })
		expect(await refused(testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId }))).toBe('PANEL_CODE_RATE_LIMITED')

		expect(await refused(testBed.resolve(RequestPanelCode).execute({ token, memberId: 'm-nobody-zzzzzzzzzzzzzz' }))).toBe(
			'PANEL_MEMBER_NOT_FOUND',
		)
	})

	/**
	 * Each request makes the owner's number DM someone. Per-member limits alone let a link holder walk the
	 * roster; the group cap bounds the whole link. Falsifier: drop the group check and the 16th member's
	 * request goes through.
	 */
	it('code requests are also capped per group — fifteen an hour across all members', async () => {
		const crowd = Array.from({ length: 16 }, (_, i) => ({
			memberId: `m-crowd-${String(i).padStart(2, '0')}-xxxxxxxxxxxxx`,
			name: `Pessoa ${i}`,
			canRelease: false,
		}))
		const token = await groupWithRoster(GROUP, crowd)
		for (const member of crowd.slice(0, 15)) await testBed.resolve(RequestPanelCode).execute({ token, memberId: member.memberId })

		const last = crowd[15]?.memberId ?? ''
		expect(await refused(testBed.resolve(RequestPanelCode).execute({ token, memberId: last }))).toBe('PANEL_CODE_RATE_LIMITED')
		// An hour later the group has its budget back.
		await age({ requestedAt: new Date(Date.now() - 61 * 60 * 1000) })
		await testBed.resolve(RequestPanelCode).execute({ token, memberId: last })
	})

	it('a member who left the roster is nobody on a device that was verified as them', async () => {
		const token = await groupWithRoster()
		const verified = await testBed
			.resolve(VerifyPanelCode)
			.execute({ token, memberId: BETO.memberId, code: await codeFor(token, BETO.memberId) })
		await testBed.resolve(SyncPanelRoster).execute({ ownerId: OWNER, groups: [{ threadId: GROUP, members: [ANA] }] })
		expect((await testBed.resolve(GetPanelIdentity).execute({ token, deviceToken: verified.deviceToken })).member).toBeUndefined()
	})

	it('rotating the link kills the sessions and the pending codes of the group', async () => {
		const token = await groupWithRoster()
		const verified = await testBed
			.resolve(VerifyPanelCode)
			.execute({ token, memberId: ANA.memberId, code: await codeFor(token, ANA.memberId) })
		await testBed.resolve(RequestPanelCode).execute({ token, memberId: BETO.memberId })

		const rotated = await testBed.resolve(RotatePanelLink).execute({ ownerId: OWNER, threadId: GROUP })
		expect(
			(await testBed.resolve(GetPanelIdentity).execute({ token: rotated.token, deviceToken: verified.deviceToken })).member,
		).toBeUndefined()
		expect(await refused(testBed.resolve(GetPanelIdentity).execute({ token, deviceToken: verified.deviceToken }))).toBe('PANEL_NOT_FOUND')
		expect((await pull()).deliveries).toEqual([])
	})

	it("another group's token neither sees this device nor verifies this group's code", async () => {
		const token = await groupWithRoster()
		const otherToken = await groupWithRoster(OTHER_GROUP, [ANA])
		const code = await codeFor(token, ANA.memberId)

		// Same memberId string in the other group (the daemon derives ids per group, but the cloud must
		// not rely on that): the code was issued for THIS group only.
		expect(await refused(testBed.resolve(VerifyPanelCode).execute({ token: otherToken, memberId: ANA.memberId, code }))).toBe(
			'PANEL_CODE_INVALID',
		)
		const verified = await testBed.resolve(VerifyPanelCode).execute({ token, memberId: ANA.memberId, code })
		expect(
			(await testBed.resolve(GetPanelIdentity).execute({ token: otherToken, deviceToken: verified.deviceToken })).member,
		).toBeUndefined()
	})
})

const THIRD_GROUP = '019e4d24-6524-7041-9e1c-8108180cde22'
/** Ana's opaque person id — the same in every group of one owner (the daemon's `personIdOf`). */
const ANA_PERSON = 'p-ana-ppppppppppppppppp'
const ANA_IN_EQUIPE = { ...ANA, personId: ANA_PERSON }
/** Ana in another group: another memberId (ids are per group), the same person — and no grant there. */
const ANA_IN_ACME = { memberId: 'm-ana-acme-ccccccccccccc', name: 'Ana', canRelease: false, personId: ANA_PERSON }
const BETO_IN_EQUIPE = { ...BETO, personId: 'p-beto-qqqqqqqqqqqqqqqq' }

/**
 * ONE IDENTIFICATION FOR ALL OF A PERSON'S GROUPS (painel por pessoa, `.specs/2026-11-30-painel-por-pessoa-design.md`)
 * against a real Postgres (PGlite).
 *
 * What must hold: a person session counts on a group only for the SAME owner and only while that group's
 * CURRENT roster has the person — answering that group's own member; a roster without person ids behaves
 * exactly as before; a per-group session is promoted on `/me` once its member has a person id; "Sair"
 * ends the session everywhere; rotating the group a person session was opened on ends it everywhere; the
 * group list shows exactly the groups the visitor is identified on.
 */
describe('panel — one identification for all of a person’s groups', () => {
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

	type Member = { memberId: string; name: string; canRelease: boolean; personId?: string }
	/** Create a group's link with a name and push its roster; returns the link token. */
	const group = async (threadId: string, name: string, members: Member[], ownerId = OWNER) => {
		const { groups } = await testBed.resolve(SyncPanel).execute({ ownerId, groups: [{ threadId, name }], issues: [] })
		await roster(threadId, members, ownerId)
		return groups[0]?.token ?? ''
	}
	const roster = (threadId: string, members: Member[], ownerId = OWNER) =>
		testBed.resolve(SyncPanelRoster).execute({ ownerId, groups: [{ threadId, members }] })
	/** Ask for a code, let the daemon pull it, type it: returns the verify answer (with the session token). */
	const verify = async (token: string, memberId: string, ownerId = OWNER) => {
		await testBed.resolve(RequestPanelCode).execute({ token, memberId })
		const { deliveries } = await testBed.resolve(SyncPanelRoster).execute({ ownerId, groups: [] })
		const code = deliveries.find(delivery => delivery.memberId === memberId)?.code ?? ''
		return testBed.resolve(VerifyPanelCode).execute({ token, memberId, code })
	}
	const me = (token: string, tokens: { personToken?: string; deviceToken?: string }) =>
		testBed.resolve(GetPanelIdentity).execute({ token, ...tokens })
	const groupsOf = (token: string, tokens: { personToken?: string; deviceToken?: string }) =>
		testBed.resolve(ListPanelGroups).execute({ token, ...tokens })

	it('a person session identifies on another group of the same owner as THAT group’s member, and lists both', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA_IN_EQUIPE, BETO_IN_EQUIPE])
		const acme = await group(OTHER_GROUP, 'Acme', [ANA_IN_ACME])

		const verified = await verify(equipe, ANA.memberId)
		expect(verified.person).toBe(true)
		// The member as the panel shows it — never the person id.
		expect(verified.member).toEqual(ANA)

		const there = await me(acme, { personToken: verified.deviceToken })
		expect(there.member).toEqual({ memberId: ANA_IN_ACME.memberId, name: 'Ana', canRelease: false })
		expect((await groupsOf(acme, { personToken: verified.deviceToken })).groups).toEqual([
			{ token: acme, name: 'Acme', current: true },
			{ token: equipe, name: 'Equipe', current: false },
		])
	})

	it('a person session of owner A never identifies on a group of owner B, even with the same person id', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA_IN_EQUIPE])
		const foreign = await group(THIRD_GROUP, 'Alheio', [{ ...ANA_IN_ACME, memberId: 'm-ana-foreign-ffffffffff' }], OTHER_OWNER)

		const verified = await verify(equipe, ANA.memberId)
		expect((await me(foreign, { personToken: verified.deviceToken })).member).toBeUndefined()
		expect((await groupsOf(foreign, { personToken: verified.deviceToken })).groups).toEqual([])
		expect((await groupsOf(equipe, { personToken: verified.deviceToken })).groups).toEqual([
			{ token: equipe, name: 'Equipe', current: true },
		])
	})

	it('a person removed from the target roster is nobody there and the group is no longer listed', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA_IN_EQUIPE])
		const acme = await group(OTHER_GROUP, 'Acme', [ANA_IN_ACME])
		const verified = await verify(equipe, ANA.memberId)
		expect((await me(acme, { personToken: verified.deviceToken })).member).toBeDefined()

		await roster(OTHER_GROUP, [])
		expect((await me(acme, { personToken: verified.deviceToken })).member).toBeUndefined()
		expect((await groupsOf(equipe, { personToken: verified.deviceToken })).groups).toEqual([
			{ token: equipe, name: 'Equipe', current: true },
		])
	})

	it('a roster without person ids behaves as before: a per-group session, nobody elsewhere, only the current group listed', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA, BETO])
		const acme = await group(OTHER_GROUP, 'Acme', [{ memberId: ANA_IN_ACME.memberId, name: 'Ana', canRelease: false }])

		const verified = await verify(equipe, ANA.memberId)
		expect(verified.person).toBe(false)
		expect((await me(equipe, { deviceToken: verified.deviceToken })).member).toEqual(ANA)
		expect((await me(acme, { deviceToken: verified.deviceToken })).member).toBeUndefined()
		expect((await me(acme, { personToken: verified.deviceToken })).member).toBeUndefined()
		expect((await groupsOf(equipe, { deviceToken: verified.deviceToken })).groups).toEqual([
			{ token: equipe, name: 'Equipe', current: true },
		])
	})

	it('the group list: nobody → none; sorted by name; the current one flagged; an unknown link is not found', async () => {
		const zeta = await group(GROUP, 'Zeta', [ANA_IN_EQUIPE])
		const acme = await group(OTHER_GROUP, 'Acme', [ANA_IN_ACME])
		const mid = await group(THIRD_GROUP, 'Meio', [{ ...ANA_IN_ACME, memberId: 'm-ana-meio-mmmmmmmmmmmmm' }])

		expect((await groupsOf(zeta, {})).groups).toEqual([])
		expect((await groupsOf(zeta, { personToken: 'not-a-session' })).groups).toEqual([])
		const verified = await verify(mid, 'm-ana-meio-mmmmmmmmmmmmm')
		expect((await groupsOf(zeta, { personToken: verified.deviceToken })).groups).toEqual([
			{ token: acme, name: 'Acme', current: false },
			{ token: mid, name: 'Meio', current: false },
			{ token: zeta, name: 'Zeta', current: true },
		])
		expect(await refused(groupsOf('x'.repeat(43), { personToken: verified.deviceToken }))).toBe('PANEL_NOT_FOUND')
	})

	it('/me promotes a per-group session once its member has a person id — then it counts on all the person’s groups', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA])
		const acme = await group(OTHER_GROUP, 'Acme', [{ memberId: ANA_IN_ACME.memberId, name: 'Ana', canRelease: false }])
		const verified = await verify(equipe, ANA.memberId)
		expect(verified.person).toBe(false)
		// Still no person id on the roster: nothing to promote.
		expect((await me(equipe, { deviceToken: verified.deviceToken })).promoted).toBe(false)

		// The daemon now sends person ids.
		await roster(GROUP, [ANA_IN_EQUIPE])
		await roster(OTHER_GROUP, [ANA_IN_ACME])
		expect(await me(equipe, { deviceToken: verified.deviceToken })).toEqual({ member: ANA, promoted: true })
		// The same token, now in the person cookie, opens the other group — and a second /me via it promotes nothing.
		expect((await me(acme, { personToken: verified.deviceToken })).member?.memberId).toBe(ANA_IN_ACME.memberId)
		expect((await me(equipe, { personToken: verified.deviceToken })).promoted).toBe(false)
	})

	it('/me does not promote over a live person session the browser already holds (another owner’s)', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA])
		const foreign = await group(THIRD_GROUP, 'Alheio', [{ ...ANA_IN_ACME, memberId: 'm-ana-foreign-ffffffffff' }], OTHER_OWNER)
		const legacy = await verify(equipe, ANA.memberId)
		const person = await verify(foreign, 'm-ana-foreign-ffffffffff', OTHER_OWNER)
		expect(person.person).toBe(true)

		await roster(GROUP, [ANA_IN_EQUIPE])
		// The person cookie is nobody here, the group's own cookie is Ana — and it stays a per-group session.
		expect(await me(equipe, { personToken: person.deviceToken, deviceToken: legacy.deviceToken })).toEqual({ member: ANA, promoted: false })
	})

	it('"Sair" on one group ends the person session on all of them', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA_IN_EQUIPE])
		const acme = await group(OTHER_GROUP, 'Acme', [ANA_IN_ACME])
		const verified = await verify(equipe, ANA.memberId)

		await testBed.resolve(ForgetPanelDevice).execute({ token: acme, personToken: verified.deviceToken })
		expect((await me(equipe, { personToken: verified.deviceToken })).member).toBeUndefined()
		expect((await me(acme, { personToken: verified.deviceToken })).member).toBeUndefined()
	})

	it('"Sair" through a group the session is nobody on ends nothing', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA_IN_EQUIPE])
		const acme = await group(OTHER_GROUP, 'Acme', [BETO_IN_EQUIPE])
		const verified = await verify(equipe, ANA.memberId)

		await testBed.resolve(ForgetPanelDevice).execute({ token: acme, personToken: verified.deviceToken })
		expect((await me(equipe, { personToken: verified.deviceToken })).member).toEqual(ANA)
	})

	it('rotating the link of the group a person session was opened on ends it everywhere', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA_IN_EQUIPE])
		const acme = await group(OTHER_GROUP, 'Acme', [ANA_IN_ACME])
		const verified = await verify(equipe, ANA.memberId)

		await testBed.resolve(RotatePanelLink).execute({ ownerId: OWNER, threadId: GROUP })
		expect((await me(acme, { personToken: verified.deviceToken })).member).toBeUndefined()
		expect((await groupsOf(acme, { personToken: verified.deviceToken })).groups).toEqual([])
	})

	it('a person cookie that is nobody here falls through to the group’s own cookie', async () => {
		const equipe = await group(GROUP, 'Equipe', [ANA, BETO])
		const acme = await group(OTHER_GROUP, 'Acme', [ANA_IN_ACME])
		const beto = await verify(equipe, BETO.memberId)
		const ana = await verify(acme, ANA_IN_ACME.memberId)
		expect((await me(equipe, { personToken: ana.deviceToken, deviceToken: beto.deviceToken })).member).toEqual(BETO)
	})
})
