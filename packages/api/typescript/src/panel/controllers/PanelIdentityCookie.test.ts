import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import type { HttpControllerRequest } from '@codm/core-typescript'
import { TestBed } from '@test/support'
import { SyncPanel } from '../usecases/SyncPanel'
import { SyncPanelRoster } from '../usecases/SyncPanelRoster'
import { RequestPanelCode } from '../usecases/RequestPanelCode'
import { VerifyPanelCodeController } from './VerifyPanelCode'
import { GetPanelIdentityController } from './GetPanelIdentity'
import { ForgetPanelDeviceController } from './ForgetPanelDevice'
import { RequestPanelActionController } from './RequestPanelAction'
import { GetPanelActionController } from './GetPanelAction'
import { ListPanelGroupsController } from './ListPanelGroups'
import { ListPanelMembersController } from './ListPanelMembers'
import { IssueLifeState, IssueStatus, PanelActionKind, PanelActionStatus } from '@codm/contracts-typescript/wire/enums'

const OWNER = '019e4d24-6524-7041-9e1c-8108180cde10'
const GROUP = '019e4d24-6524-7041-9e1c-8108180cde20'
const ANA = { memberId: 'm-ana-aaaaaaaaaaaaaaaaaa', name: 'Ana', canRelease: true }
const ISSUE = '019e4d24-6524-7041-9e1c-8108180cde30'

/**
 * THE DEVICE COOKIE end to end through the HTTP controllers (fase 2, item 6a): verify answers with the
 * cookie (HttpOnly, Secure, SameSite=Strict, this panel's path, 30 days) and never the token in the
 * body; that cookie on a later request is who `/me` says; `/forget` clears it.
 */
describe('panel — the device cookie through the controllers', () => {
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

	const request = (
		token: string,
		path: string,
		init: { cookie?: string; body?: Record<string, unknown> } = {},
	): HttpControllerRequest<unknown> => {
		const url = `https://cloud.test/panel/g/${token}/${path}`
		const raw = new Request(url, { method: init.body ? 'POST' : 'GET', headers: init.cookie ? { cookie: init.cookie } : {} })
		return { url, ctx: {}, params: { token }, ...(init.body ? { body: init.body } : {}), raw }
	}

	/** A group with one issue and ANA verified; returns the link token and ANA's device cookie. */
	const verifiedDevice = async () => {
		const issue = {
			issueId: ISSUE,
			threadId: GROUP,
			key: 'APP-1',
			title: 'Toggle de dark mode',
			status: IssueStatus.WORKING,
			lifeState: IssueLifeState.RUNNING,
			archived: false,
			timeline: [],
			updatedAt: '2026-11-13T10:00:00.000Z',
		}
		const { groups } = await testBed
			.resolve(SyncPanel)
			.execute({ ownerId: OWNER, groups: [{ threadId: GROUP, name: 'Equipe' }], issues: [issue] })
		const token = groups[0]?.token ?? ''
		await testBed.resolve(SyncPanelRoster).execute({ ownerId: OWNER, groups: [{ threadId: GROUP, members: [ANA] }] })
		await testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId })
		const code = (await testBed.resolve(SyncPanelRoster).execute({ ownerId: OWNER, groups: [] })).deliveries[0]?.code ?? ''
		const verified = await testBed
			.resolve(VerifyPanelCodeController)
			.executeController(request(token, 'verify', { body: { memberId: ANA.memberId, code } }))
		return { token, cookie: (verified.headers.get('set-cookie') ?? '').split(';')[0] ?? '' }
	}

	it('verify sets the scoped cookie, /me reads it back, /forget clears it', async () => {
		const { groups } = await testBed
			.resolve(SyncPanel)
			.execute({ ownerId: OWNER, groups: [{ threadId: GROUP, name: 'Equipe' }], issues: [] })
		const token = groups[0]?.token ?? ''
		await testBed.resolve(SyncPanelRoster).execute({ ownerId: OWNER, groups: [{ threadId: GROUP, members: [ANA] }] })
		await testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId })
		const code = (await testBed.resolve(SyncPanelRoster).execute({ ownerId: OWNER, groups: [] })).deliveries[0]?.code ?? ''

		const verified = await testBed
			.resolve(VerifyPanelCodeController)
			.executeController(request(token, 'verify', { body: { memberId: ANA.memberId, code } }))
		expect(verified.status).toBe(200)
		expect(await verified.json()).toEqual({ member: ANA })
		const setCookie = verified.headers.get('set-cookie') ?? ''
		expect(setCookie).toMatch(
			new RegExp(`^codm_panel=[A-Za-z0-9_-]{40,}; Path=/panel/g/${token}; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$`),
		)
		const cookie = setCookie.split(';')[0] ?? ''

		const me = await testBed.resolve(GetPanelIdentityController).executeController(request(token, 'me', { cookie: `other=1; ${cookie}` }))
		expect(await me.json()).toEqual({ member: ANA })
		const nobody = await testBed.resolve(GetPanelIdentityController).executeController(request(token, 'me'))
		expect(await nobody.json()).toEqual({})

		const forgot = await testBed.resolve(ForgetPanelDeviceController).executeController(request(token, 'forget', { cookie, body: {} }))
		expect(forgot.status).toBe(204)
		expect(forgot.headers.getSetCookie()).toEqual([
			'codm_panel_person=gone; Path=/panel; Max-Age=0; HttpOnly; Secure; SameSite=Strict',
			`codm_panel=gone; Path=/panel/g/${token}; Max-Age=0; HttpOnly; Secure; SameSite=Strict`,
		])
		const after = await testBed.resolve(GetPanelIdentityController).executeController(request(token, 'me', { cookie }))
		expect(await after.json()).toEqual({})
	})

	it('an action posted WITH the device cookie is accepted (202) and readable; without it the device is nobody', async () => {
		const { token, cookie } = await verifiedDevice()
		const pause = { kind: PanelActionKind.PAUSE, issueId: ISSUE }

		const posted = await testBed.resolve(RequestPanelActionController).executeController(request(token, 'actions', { cookie, body: pause }))
		expect(posted.status).toBe(202)
		const { actionId, status } = (await posted.json()) as { actionId: string; status: string }
		expect(status).toBe(PanelActionStatus.PENDING)

		const read = await testBed
			.resolve(GetPanelActionController)
			.executeController({ ...request(token, `actions/${actionId}`, { cookie }), params: { token, actionId } })
		expect(await read.json()).toEqual({ actionId, kind: PanelActionKind.PAUSE, status: PanelActionStatus.PENDING })

		const refusal = (promise: Promise<unknown>) =>
			promise.then(
				() => undefined,
				(error: unknown) => ({ name: (error as { name?: string }).name, status: (error as { status?: number }).status }),
			)
		const controller = testBed.resolve(RequestPanelActionController)
		expect(await refusal(controller.executeController(request(token, 'actions', { body: pause })))).toEqual({
			name: 'PANEL_MEMBER_NOT_FOUND',
			status: 404,
		})
		// The body is the discriminated union: a steer without its text is not a steer.
		const malformed = await refusal(
			controller.executeController(request(token, 'actions', { cookie, body: { kind: PanelActionKind.STEER, issueId: ISSUE } })),
		)
		expect(malformed?.status).toBe(400)
	})

	describe('painel por pessoa — the person cookie', () => {
		const PERSON = 'p-ana-ppppppppppppppppp'
		const OTHER_GROUP = '019e4d24-6524-7041-9e1c-8108180cde21'
		const ANA_THERE = { memberId: 'm-ana-other-ooooooooooooo', name: 'Ana', canRelease: false }
		const personCookie = /^codm_panel_person=([A-Za-z0-9_-]{40,}); Path=\/panel; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/
		const clearsGroupCookie = (token: string) => `codm_panel=gone; Path=/panel/g/${token}; Max-Age=0; HttpOnly; Secure; SameSite=Strict`

		/** Two groups of the owner with Ana on both (person ids or not); Ana asks for a code on the first. */
		const twoGroups = async (withPerson: boolean) => {
			const { groups } = await testBed.resolve(SyncPanel).execute({
				ownerId: OWNER,
				groups: [
					{ threadId: GROUP, name: 'Equipe' },
					{ threadId: OTHER_GROUP, name: 'Acme' },
				],
				issues: [],
			})
			const token = groups.find(group => group.threadId === GROUP)?.token ?? ''
			const otherToken = groups.find(group => group.threadId === OTHER_GROUP)?.token ?? ''
			await pushRoster(withPerson)
			await testBed.resolve(RequestPanelCode).execute({ token, memberId: ANA.memberId })
			const code = (await testBed.resolve(SyncPanelRoster).execute({ ownerId: OWNER, groups: [] })).deliveries[0]?.code ?? ''
			return { token, otherToken, code }
		}
		const pushRoster = (withPerson: boolean) =>
			testBed.resolve(SyncPanelRoster).execute({
				ownerId: OWNER,
				groups: [
					{ threadId: GROUP, members: [withPerson ? { ...ANA, personId: PERSON } : ANA] },
					{ threadId: OTHER_GROUP, members: [withPerson ? { ...ANA_THERE, personId: PERSON } : ANA_THERE] },
				],
			})
		const get = async (
			controller: { executeController(request: HttpControllerRequest<unknown>): Promise<Response> },
			req: HttpControllerRequest<unknown>,
		) => {
			const response = await controller.executeController(req)
			return { response, text: await response.text() }
		}

		it('verify of a member with a person id sets the person cookie and clears the group’s; it opens the other group too', async () => {
			const { token, otherToken, code } = await twoGroups(true)
			const verified = await get(
				testBed.resolve(VerifyPanelCodeController),
				request(token, 'verify', { body: { memberId: ANA.memberId, code } }),
			)
			expect(verified.response.status).toBe(200)
			expect(verified.response.headers.get('cache-control')).toBe('no-store')
			expect(JSON.parse(verified.text)).toEqual({ member: ANA })
			const [person, cleared] = verified.response.headers.getSetCookie()
			expect(person).toMatch(personCookie)
			expect(cleared).toBe(clearsGroupCookie(token))
			const cookie = (person ?? '').split(';')[0] ?? ''

			const me = await get(testBed.resolve(GetPanelIdentityController), request(otherToken, 'me', { cookie }))
			expect(JSON.parse(me.text)).toEqual({ member: ANA_THERE })
			const groups = await get(testBed.resolve(ListPanelGroupsController), request(otherToken, 'groups', { cookie }))
			expect(groups.response.headers.get('cache-control')).toBe('no-store')
			expect(JSON.parse(groups.text)).toEqual({
				groups: [
					{ token: otherToken, name: 'Acme', current: true },
					{ token, name: 'Equipe', current: false },
				],
			})
			const members = await get(testBed.resolve(ListPanelMembersController), request(token, 'members'))

			// The person id never reaches a browser — not in verify, /me, the member list or the group list.
			for (const { text } of [verified, me, groups, members]) {
				expect(text).not.toContain('personId')
				expect(text).not.toContain(PERSON)
			}
		})

		it('a per-group session is promoted on /me — the same token moves to the person cookie — and "Sair" clears both and ends it', async () => {
			const { token, otherToken, code } = await twoGroups(false)
			const verified = await testBed
				.resolve(VerifyPanelCodeController)
				.executeController(request(token, 'verify', { body: { memberId: ANA.memberId, code } }))
			const legacy = verified.headers.getSetCookie()
			expect(legacy).toHaveLength(1)
			const legacyCookie = (legacy[0] ?? '').split(';')[0] ?? ''
			const sessionToken = legacyCookie.slice('codm_panel='.length)

			// No person id yet: /me answers and touches no cookie.
			const before = await testBed.resolve(GetPanelIdentityController).executeController(request(token, 'me', { cookie: legacyCookie }))
			expect(before.headers.getSetCookie()).toEqual([])

			await pushRoster(true)
			const promoted = await get(testBed.resolve(GetPanelIdentityController), request(token, 'me', { cookie: legacyCookie }))
			expect(JSON.parse(promoted.text)).toEqual({ member: ANA })
			expect(promoted.text).not.toContain(PERSON)
			expect(promoted.response.headers.getSetCookie()).toEqual([
				`codm_panel_person=${sessionToken}; Path=/panel; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict`,
				clearsGroupCookie(token),
			])
			const cookie = `codm_panel_person=${sessionToken}`
			const there = await get(testBed.resolve(GetPanelIdentityController), request(otherToken, 'me', { cookie }))
			expect(JSON.parse(there.text)).toEqual({ member: ANA_THERE })

			const forgot = await testBed
				.resolve(ForgetPanelDeviceController)
				.executeController(request(otherToken, 'forget', { cookie, body: {} }))
			expect(forgot.status).toBe(204)
			expect(forgot.headers.getSetCookie()).toEqual([
				'codm_panel_person=gone; Path=/panel; Max-Age=0; HttpOnly; Secure; SameSite=Strict',
				clearsGroupCookie(otherToken),
			])
			// The session row is gone: neither cookie is anyone anywhere anymore.
			for (const [groupToken, sent] of [
				[token, cookie],
				[token, legacyCookie],
				[otherToken, cookie],
			] as const) {
				const after = await get(testBed.resolve(GetPanelIdentityController), request(groupToken, 'me', { cookie: sent }))
				expect(JSON.parse(after.text)).toEqual({})
			}
		})
	})
})
