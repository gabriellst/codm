import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TestBed, givenArtifact, givenIssue, givenThread, givenWorkspace } from '@test/support'
import { LoggingService, asInjectionToken } from '@codm/core-typescript'
import { ArtifactKind } from '@codm/contracts-typescript/wire/enums'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { ServeSignedArtifact } from '../../usecases/ServeSignedArtifact'
import { start as startArtifactLifecycle } from '../../lifecycle'
import { ArtifactLinkSigner } from '../ArtifactLinkSigner'
import { ArtifactLinkServer } from './ArtifactLinkServer'
import { BunArtifactLinkServer } from './BunArtifactLinkServer'

const HOUR_MS = 60 * 60 * 1000

/**
 * THE PUBLIC LISTENER, for real (fase 6, spec §7/§8): `Bun.serve` on an ephemeral 127.0.0.1 port, a file
 * inside the thread's workspace, links signed by the same signer the panel sync uses.
 *
 * Falsifiers: delegate unknown paths to the router and `/health` answers; judge the raw ref and the symlink
 * out of the workspace is served; drop the try/catch in `lifecycle.start` and a taken port throws out of boot.
 */
describe('BunArtifactLinkServer', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer
	let scratch: string
	let workspacePath: string
	let server: BunArtifactLinkServer
	let base: string

	class EphemeralServer extends BunArtifactLinkServer {
		requestedPort = 0
		protected override port(): number {
			return this.requestedPort
		}
	}

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: MOCK_CLOUD_OWNER_ID })
		scratch = realpathSync(mkdtempSync(join(tmpdir(), 'artifact-listener-')))
		workspacePath = join(scratch, 'ws')
		mkdirSync(join(workspacePath, 'shots'), { recursive: true })
		mkdirSync(join(scratch, 'outside'), { recursive: true })
		writeFileSync(join(workspacePath, 'shots', 'tela.png'), Buffer.from('0123456789'))
		writeFileSync(join(workspacePath, 'shots', 'notas.txt'), 'notas')
		writeFileSync(join(scratch, 'outside', 'segredo.png'), 'segredo')
		symlinkSync(join(scratch, 'outside', 'segredo.png'), join(workspacePath, 'shots', 'atalho.png'))
	})
	beforeEach(async () => {
		await testBed.reset()
		threadId = undefined
		server = new EphemeralServer(testBed.resolve(ServeSignedArtifact), testBed.resolve(LoggingService))
		await server.start()
		base = `http://127.0.0.1:${server.boundPort}`
	})
	afterEach(async () => {
		await server.stop()
	})
	afterAll(async () => {
		await testBed.destroy()
		rmSync(scratch, { recursive: true, force: true })
	})

	/** A thread whose workspace is the scratch dir, an issue on it, and an artifact recorded against both. */
	let threadId: string | undefined
	let issueCount = 0
	const givenServed = async (ref: string, kind: ArtifactKind = ArtifactKind.IMAGE, withIssue = true) => {
		// One workspace row per test (the path is unique per owner); every artifact of the test hangs off it.
		threadId ??= (await givenThread(testBed, { workspaceId: (await givenWorkspace(testBed, { path: workspacePath })).id.value })).id.value
		const thread = { id: { value: threadId } }
		issueCount += 1
		const issue = await givenIssue(testBed, { threadId: thread.id.value, key: `ART-${issueCount}` })
		return givenArtifact(testBed, thread.id.value, { kind, ref, issueId: withIssue ? issue.id.value : undefined })
	}
	const linkFor = (artifactId: string, now = new Date()): string =>
		`${base}${testBed.resolve(ArtifactLinkSigner).sign(artifactId, now).path}`

	it('serves the whole file with the fixed headers, a Range with 206, and an impossible Range with 416', async () => {
		const artifact = await givenServed(join(workspacePath, 'shots', 'tela.png'))
		const link = linkFor(artifact.id.value)

		const whole = await fetch(link)
		expect(whole.status).toBe(200)
		expect(await whole.text()).toBe('0123456789')
		expect(whole.headers.get('content-type')).toBe('image/png')
		expect(whole.headers.get('content-disposition')).toBe('inline; filename="tela.png"')
		expect(whole.headers.get('x-content-type-options')).toBe('nosniff')
		expect(whole.headers.get('content-security-policy')).toContain('sandbox')
		expect(whole.headers.get('referrer-policy')).toBe('no-referrer')
		expect(whole.headers.get('cache-control')).toMatch(/^private, max-age=\d+$/)

		const window = await fetch(link, { headers: { Range: 'bytes=2-5' } })
		expect(window.status).toBe(206)
		expect(window.headers.get('content-range')).toBe('bytes 2-5/10')
		expect(await window.text()).toBe('2345')

		const impossible = await fetch(link, { headers: { Range: 'bytes=50-' } })
		expect(impossible.status).toBe(416)
		expect(impossible.headers.get('content-range')).toBe('bytes */10')

		const head = await fetch(link, { method: 'HEAD' })
		expect(head.status).toBe(200)
		expect(head.headers.get('content-length')).toBe('10')
	})

	it('a FILE goes out as an attachment', async () => {
		const artifact = await givenServed(join(workspacePath, 'shots', 'notas.txt'), ArtifactKind.FILE)
		const response = await fetch(linkFor(artifact.id.value))
		expect(response.status).toBe(200)
		expect(response.headers.get('content-disposition')).toStartWith('attachment;')
	})

	it('a tampered signature is 403, an expired link 410 — both bodyless', async () => {
		const artifact = await givenServed(join(workspacePath, 'shots', 'tela.png'))
		const link = new URL(linkFor(artifact.id.value))
		link.searchParams.set('sig', `${link.searchParams.get('sig')?.slice(0, -2)}xx`)
		const forged = await fetch(link)
		expect(forged.status).toBe(403)
		expect(await forged.text()).toBe('')
		expect(forged.headers.get('x-content-type-options')).toBe('nosniff')

		const missing = await fetch(`${base}/a/${artifact.id.value}`)
		expect(missing.status).toBe(403)

		const expired = await fetch(linkFor(artifact.id.value, new Date(Date.now() - 25 * HOUR_MS)))
		expect(expired.status).toBe(410)
		expect(await expired.text()).toBe('')
	})

	it('outside the roots (symlink escape), a LINK, and an artifact without an issue are all 404', async () => {
		const escaped = await givenServed(join(workspacePath, 'shots', 'atalho.png'))
		expect((await fetch(linkFor(escaped.id.value))).status).toBe(404)
		const outside = await givenServed(join(scratch, 'outside', 'segredo.png'))
		expect((await fetch(linkFor(outside.id.value))).status).toBe(404)
		const link = await givenServed('https://example.com/preview', ArtifactKind.LINK)
		expect((await fetch(linkFor(link.id.value))).status).toBe(404)
		const orphan = await givenServed(join(workspacePath, 'shots', 'tela.png'), ArtifactKind.IMAGE, false)
		expect((await fetch(linkFor(orphan.id.value))).status).toBe(404)
	})

	it('only /a/:uuid answers — the local API is not reachable through the listener', async () => {
		const artifact = await givenServed(join(workspacePath, 'shots', 'tela.png'))
		for (const path of ['/health', '/openapi.json', '/threads/x/artifacts', '/a/not-a-uuid', '/a/', '/']) {
			const response = await fetch(`${base}${path}`)
			expect(response.status, path).toBe(404)
			expect(await response.text(), path).toBe('')
		}
		expect((await fetch(linkFor(artifact.id.value), { method: 'POST' })).status).toBe(404)
	})

	it('a taken port: the lifecycle start logs and returns, and the server reports not listening', async () => {
		const taken = new EphemeralServer(testBed.resolve(ServeSignedArtifact), testBed.resolve(LoggingService))
		taken.requestedPort = server.boundPort ?? 0
		const scoped = testContainer.createChildContainer()
		scoped.registerInstance(asInjectionToken(ArtifactLinkServer), taken)
		await startArtifactLifecycle(scoped)
		expect(taken.listening).toBe(false)
	})
})
