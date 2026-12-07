import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TestBed, givenArtifact, givenIssue, givenThread, givenWorkspace } from '@test/support'
import {
	ArtifactKind,
	IssueArchiveReason,
	IssueLifeState,
	IssueStatus,
	IssueTimelineItemKind,
	TranscriptKind,
} from '@codm/contracts-typescript/wire/enums'
import { IssueRepository } from '../repositories/IssueRepository'
import { ArtifactLinkServer, type MockArtifactLinkServer } from '@artifact/services/ArtifactLinkServer'
import { LINK_BUCKET_S } from '@artifact/services/ArtifactLinkSigner'
import {
	ArtifactPublicOrigin,
	ArtifactSourcePolicy,
	type MockArtifactSourcePolicy,
	type MockOrigin,
} from '@artifact/services/ArtifactPublicOrigin'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { ThreadRepository } from '@thread/repositories/ThreadRepository'
import { PanelPublisher, type MockPanelPublisher } from '../services/PanelPublisher'
import { PublishPanelSnapshot } from './PublishPanelSnapshot'
import { RotateThreadPanelLink } from './RotateThreadPanelLink'

/**
 * THE PANEL PUSH (fase 1). Every run sends the groups (the daemon's heartbeat) and only the issues that
 * changed; not logged in sends nothing and forgets nothing; the group link is known once a push returns it.
 *
 * Falsifiers: drop the fingerprint check and the second run resends the issue; remember fingerprints
 * before a successful send and the offline run swallows the issue forever.
 */
describe('PublishPanelSnapshot', () => {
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

	it('sends groups every run and only the issues that changed; offline sends and remembers nothing', async () => {
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID })
		const issue = await givenIssue(testBed, { threadId: thread.id.value, key: 'APP-1' })
		const publisher = testBed.resolve(PanelPublisher) as MockPanelPublisher
		const run = () => testBed.resolve(PublishPanelSnapshot).execute({})

		publisher.offline = true
		expect(await run()).toEqual({ sent: false, groups: 1, issues: 0 })

		publisher.offline = false
		expect(await run()).toEqual({ sent: true, groups: 1, issues: 1 })
		const first = publisher.batches.at(-1)
		expect(first?.groups.map(group => group.threadId)).toEqual([thread.id.value])
		expect(first?.issues.map(row => row.key)).toEqual(['APP-1'])
		expect(publisher.linkOf(thread.id.value)).toBe(`https://cloud.test/panel/g/token-${thread.id.value}`)

		// Nothing changed: the groups go (heartbeat), the issue does not.
		expect(await run()).toEqual({ sent: true, groups: 1, issues: 0 })

		// Something happened to the issue: it goes again, with the new moment in its timeline.
		thread.recordEntry({ kind: TranscriptKind.SYSTEM, text: 'prévia pronta', issueId: issue.id.value })
		await testBed.resolve(ThreadRepository).save(thread)
		expect(await run()).toEqual({ sent: true, groups: 1, issues: 1 })
		expect(publisher.batches.at(-1)?.issues[0]?.timeline.some(item => item.kind === 'MESSAGE')).toBe(true)
	})

	it('the console reads a group link once pushed, and rotating replaces it; before any push there is none to rotate', async () => {
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID })
		await givenIssue(testBed, { threadId: thread.id.value, key: 'APP-2' })
		const fresh = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID })

		await testBed.resolve(PublishPanelSnapshot).execute({})
		expect((testBed.resolve(PanelPublisher) as MockPanelPublisher).linkOf(thread.id.value)).toBe(
			`https://cloud.test/panel/g/token-${thread.id.value}`,
		)
		expect((await testBed.resolve(RotateThreadPanelLink).execute({ threadId: thread.id.value })).url).toBe(
			`https://cloud.test/panel/g/rotated-${thread.id.value}`,
		)

		const refused = await testBed
			.resolve(RotateThreadPanelLink)
			.execute({ threadId: fresh.id.value })
			.then(
				() => undefined,
				(error: unknown) => error,
			)
		expect(refused).toEqual(expect.objectContaining({ name: 'PANEL_LINK_UNAVAILABLE' }))
	})
})

/**
 * ARTIFACT LINKS IN THE PUSH (fase 6, `.specs/2026-11-30-artefatos-via-tunel-design.md` §3/§8). With the
 * tunnel off nothing changes; on, each servable ARTIFACT item carries a signed `access`, and the fingerprint
 * includes it — stable inside a 6 h bucket, new on the next bucket or a new tunnel hostname.
 *
 * Falsifiers: decorate AFTER the fingerprint and the new-bucket / new-origin runs send nothing; sign with
 * `exp = now + 24h` and the second run in the same bucket resends; skip the schema check and the
 * `javascript:` LINK reaches the batch.
 */
describe('PublishPanelSnapshot — artifact access', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer
	let scratch: string
	let origin: MockOrigin
	let listener: MockArtifactLinkServer
	let sourcePolicy: MockArtifactSourcePolicy
	/** Inside a bucket, with room on both sides: bucket start + 1 h. */
	const BUCKET_MS = LINK_BUCKET_S * 1000
	const T0 = Math.ceil(Date.now() / BUCKET_MS) * BUCKET_MS + 60 * 60 * 1000

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: MOCK_CLOUD_OWNER_ID })
		scratch = realpathSync(mkdtempSync(join(tmpdir(), 'panel-artifact-access-')))
		mkdirSync(join(scratch, 'ws'), { recursive: true })
		writeFileSync(join(scratch, 'ws', 'tela.png'), 'png')
	})
	beforeEach(async () => {
		await testBed.reset()
		origin = testBed.resolve(ArtifactPublicOrigin) as MockOrigin
		listener = testBed.resolve(ArtifactLinkServer) as MockArtifactLinkServer
		sourcePolicy = testBed.resolve(ArtifactSourcePolicy) as MockArtifactSourcePolicy
	})
	afterEach(() => {
		// The mocks are singletons of the shared container: leave them `off` for every other suite.
		origin.origin = undefined
		listener.isListening = false
		sourcePolicy.shareLinks = false
		setSystemTime()
	})
	afterAll(async () => {
		await testBed.destroy()
		rmSync(scratch, { recursive: true, force: true })
	})

	const givenIssueWithArtifacts = async () => {
		const workspace = await givenWorkspace(testBed, { path: join(scratch, 'ws') })
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, workspaceId: workspace.id.value })
		const issue = await givenIssue(testBed, { threadId: thread.id.value, key: 'ART-1' })
		const image = await givenArtifact(testBed, thread.id.value, { issueId: issue.id.value, ref: join(scratch, 'ws', 'tela.png') })
		const link = await givenArtifact(testBed, thread.id.value, {
			issueId: issue.id.value,
			kind: ArtifactKind.LINK,
			name: 'prévia',
			ref: 'https://preview.example.com/app',
		})
		const hostile = await givenArtifact(testBed, thread.id.value, {
			issueId: issue.id.value,
			kind: ArtifactKind.LINK,
			name: 'hostil',
			ref: 'javascript:alert(1)',
		})
		return { image, link, hostile }
	}
	const publisher = () => testBed.resolve(PanelPublisher) as MockPanelPublisher
	const run = () => testBed.resolve(PublishPanelSnapshot).execute({})
	const accessOf = (artifactId: string) =>
		publisher()
			.batches.at(-1)
			?.issues[0]?.timeline.flatMap(item =>
				item.kind === IssueTimelineItemKind.ARTIFACT && item.artifactId === artifactId ? [item.access] : [],
			)[0]

	it('off (the default): the ARTIFACT items go out without access, LINKs included', async () => {
		const { image, link } = await givenIssueWithArtifacts()
		expect(await run()).toEqual({ sent: true, groups: 1, issues: 1 })
		expect(accessOf(image.id.value)).toBeUndefined()
		expect(accessOf(link.id.value)).toBeUndefined()
	})

	it('an origin without a listening server signs nothing', async () => {
		const { image } = await givenIssueWithArtifacts()
		origin.origin = new URL('https://a-b.trycloudflare.com')
		await run()
		expect(accessOf(image.id.value)).toBeUndefined()
	})

	it('on: a signed proxy URL for the file, the LINK its own URL, and the javascript: LINK nothing', async () => {
		const { image, link, hostile } = await givenIssueWithArtifacts()
		origin.origin = new URL('https://a-b.trycloudflare.com')
		listener.isListening = true
		sourcePolicy.shareLinks = true
		setSystemTime(new Date(T0))

		expect(await run()).toEqual({ sent: true, groups: 1, issues: 1 })
		const signed = accessOf(image.id.value)
		expect(signed?.url).toStartWith(`https://a-b.trycloudflare.com/a/${image.id.value}?exp=`)
		expect(signed?.url).toContain('&sig=')
		expect(signed?.expiresAt).toBe(new Date(T0 - 60 * 60 * 1000 + 24 * 60 * 60 * 1000).toISOString())
		expect(accessOf(link.id.value)).toEqual({ url: 'https://preview.example.com/app' })
		expect(accessOf(hostile.id.value)).toBeUndefined()
	})

	it('the fingerprint holds inside the 6 h bucket and moves on the next bucket and on a new origin', async () => {
		await givenIssueWithArtifacts()
		origin.origin = new URL('https://a-b.trycloudflare.com')
		listener.isListening = true

		setSystemTime(new Date(T0))
		expect((await run()).issues).toBe(1)
		setSystemTime(new Date(T0 + 4 * 60 * 60 * 1000))
		expect((await run()).issues).toBe(0)

		setSystemTime(new Date(T0 + BUCKET_MS))
		expect((await run()).issues).toBe(1)
		expect((await run()).issues).toBe(0)

		origin.origin = new URL('https://c-d.trycloudflare.com')
		expect((await run()).issues).toBe(1)
	})

	it('a finished task archived after 24h still goes to the panel ("Concluída" lists them all) — once, then re-checked hourly so its links refresh', async () => {
		const workspace = await givenWorkspace(testBed, { path: join(scratch, 'ws') })
		const thread = await givenThread(testBed, { ownerId: MOCK_CLOUD_OWNER_ID, workspaceId: workspace.id.value })
		const done = await givenIssue(testBed, { threadId: thread.id.value, key: 'ART-5', status: IssueStatus.COMPLETED })
		const abandoned = await givenIssue(testBed, { threadId: thread.id.value, key: 'ART-6' })
		const image = await givenArtifact(testBed, thread.id.value, { issueId: done.id.value, ref: join(scratch, 'ws', 'tela.png') })
		done.archive(IssueArchiveReason.AUTO_24H)
		abandoned.archive(IssueArchiveReason.MANUAL)
		await testBed.resolve(IssueRepository).save(done)
		await testBed.resolve(IssueRepository).save(abandoned)
		origin.origin = new URL('https://a-b.trycloudflare.com')
		listener.isListening = true

		// Three days later — far past the archived-report window; still bucket start + 1 h.
		const later = T0 + 3 * 24 * 60 * 60 * 1000
		setSystemTime(new Date(later))
		expect((await run()).issues).toBe(1)
		const sent = publisher().batches.at(-1)?.issues ?? []
		expect(sent.map(row => [row.key, row.archived, row.lifeState])).toEqual([['ART-5', true, IssueLifeState.DONE]])
		const firstLink = accessOf(image.id.value)?.url
		expect(firstLink).toBeDefined()

		// Settled: not resent run after run.
		expect((await run()).issues).toBe(0)
		setSystemTime(new Date(later + 2 * 60 * 60 * 1000))
		expect((await run()).issues).toBe(0)

		// Next link bucket: the hourly re-check sees the re-signed link and resends it.
		setSystemTime(new Date(later + BUCKET_MS))
		expect((await run()).issues).toBe(1)
		expect(accessOf(image.id.value)?.url).not.toBe(firstLink)
		expect((await run()).issues).toBe(0)
	})
})
