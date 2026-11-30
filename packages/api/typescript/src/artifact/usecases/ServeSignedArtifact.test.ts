import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, type DependencyContainer } from 'tsyringe-neo'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TestBed, givenArtifact, givenIssue, givenThread, givenWorkspace } from '@test/support'
import { ArtifactKind } from '@codm/contracts-typescript/wire/enums'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { ArtifactLinkSigner } from '../services/ArtifactLinkSigner'
import { ServeSignedArtifact } from './ServeSignedArtifact'

/**
 * The named answers of the link listener's one operation (fase 6, spec §5). The HTTP mapping is measured
 * by the listener suite; here, which NAME each refusal carries — the signature first, then the row, then
 * the realpath judgement.
 */
describe('ServeSignedArtifact', () => {
	let testBed: TestBed
	let testContainer: DependencyContainer
	let scratch: string

	beforeAll(async () => {
		testContainer = container.createChildContainer()
		testBed = await TestBed.create('integration', { testContainer, ownerId: MOCK_CLOUD_OWNER_ID })
		scratch = realpathSync(mkdtempSync(join(tmpdir(), 'artifact-serve-uc-')))
		mkdirSync(join(scratch, 'ws'), { recursive: true })
		writeFileSync(join(scratch, 'ws', 'tela.png'), 'png')
		writeFileSync(join(scratch, 'ws', 'page.html'), '<html>')
	})
	beforeEach(async () => {
		await testBed.reset()
	})
	afterAll(async () => {
		await testBed.destroy()
		rmSync(scratch, { recursive: true, force: true })
	})

	const serve = (artifactId: string, now = new Date(), sigOverride?: string) => {
		const url = new URL(testBed.resolve(ArtifactLinkSigner).sign(artifactId, now).path, 'https://x.test')
		return testBed
			.resolve(ServeSignedArtifact)
			.execute({ artifactId, exp: url.searchParams.get('exp') ?? '', sig: sigOverride ?? url.searchParams.get('sig') ?? '' })
			.then(
				file => file,
				(error: unknown) => (error instanceof Error ? error.name : 'non-error'),
			)
	}

	it('serves the realpath of a file in the workspace; refuses in order: signature, row, judgement', async () => {
		const workspace = await givenWorkspace(testBed, { path: join(scratch, 'ws') })
		const thread = await givenThread(testBed, { workspaceId: workspace.id.value })
		const issue = await givenIssue(testBed, { threadId: thread.id.value, key: 'SRV-1' })
		const image = await givenArtifact(testBed, thread.id.value, { issueId: issue.id.value, ref: join(scratch, 'ws', 'tela.png') })

		expect(await serve(image.id.value)).toEqual({
			path: join(scratch, 'ws', 'tela.png'),
			fileName: 'tela.png',
			contentType: 'image/png',
			size: 3,
			disposition: 'inline',
		})
		expect(await serve(image.id.value, new Date(), 'forged')).toBe('ARTIFACT_LINK_INVALID')
		expect(await serve(image.id.value, new Date(Date.now() - 25 * 60 * 60 * 1000))).toBe('ARTIFACT_LINK_EXPIRED')
		// A forged link for an id that does not exist learns nothing more than a forged link for one that does.
		expect(await serve('019e4d24-6524-7041-9e1c-8108180cddaf', new Date(), 'forged')).toBe('ARTIFACT_LINK_INVALID')
		expect(await serve('019e4d24-6524-7041-9e1c-8108180cddaf')).toBe('ARTIFACT_NOT_FOUND')

		const noIssue = await givenArtifact(testBed, thread.id.value, { ref: join(scratch, 'ws', 'tela.png') })
		expect(await serve(noIssue.id.value)).toBe('ARTIFACT_NOT_FOUND')
		const gone = await givenArtifact(testBed, thread.id.value, { issueId: issue.id.value, ref: join(scratch, 'ws', 'gone.png') })
		expect(await serve(gone.id.value)).toBe('ARTIFACT_NOT_FOUND')
		const page = await givenArtifact(testBed, thread.id.value, { issueId: issue.id.value, ref: join(scratch, 'ws', 'page.html') })
		expect(await serve(page.id.value)).toBe('ARTIFACT_NOT_SERVABLE')
		const link = await givenArtifact(testBed, thread.id.value, {
			issueId: issue.id.value,
			kind: ArtifactKind.LINK,
			ref: 'https://example.com',
		})
		expect(await serve(link.id.value)).toBe('ARTIFACT_NOT_SERVABLE')
	})
})
