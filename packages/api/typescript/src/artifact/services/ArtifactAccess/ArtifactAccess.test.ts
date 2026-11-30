import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { container, injectable, type DependencyContainer } from 'tsyringe-neo'
import { TestBed } from '@test/support'
import { LibSqlDatabaseDriver, LoggingService } from '@codm/core-typescript'
import { ArtifactKind, IssueTimelineItemKind } from '@codm/contracts-typescript/wire/enums'
import type { IssueTimelineItem } from '@shared/schemas'
import { MOCK_CLOUD_OWNER_ID } from '@shared/services/CloudSession/MockCloudSession'
import { ArtifactRepository } from '../../repositories/ArtifactRepository'
import { ArtifactLinkSigner } from '../ArtifactLinkSigner'
import { MockArtifactLinkServer } from '../ArtifactLinkServer'
import { ArtifactPublicOrigin, MockArtifactSourcePolicy } from '../ArtifactPublicOrigin'
import { ArtifactAccess } from './ArtifactAccess'

/** An origin whose discovery blows up — a broken dependency the sync must survive. */
@injectable()
class ExplodingOrigin extends ArtifactPublicOrigin {
	async current(): Promise<URL | undefined> {
		throw new Error('metrics endpoint exploded')
	}
}

/**
 * `decorate` is TOTAL (fase 6, spec §5): whatever fails while building links, the timeline comes back as it
 * came, so the panel sync never breaks over an artifact link. Falsifier: drop the try/catch and this throws.
 */
describe('ArtifactAccess — total', () => {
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

	const items: IssueTimelineItem[] = [
		{ kind: IssueTimelineItemKind.TURN_STARTED, id: 'turn-1', at: '2026-11-30T12:00:00.000Z' },
		{
			kind: IssueTimelineItemKind.ARTIFACT,
			id: '019e4d24-6524-7041-9e1c-8108180cddaf',
			at: '2026-11-30T12:00:01.000Z',
			artifactId: '019e4d24-6524-7041-9e1c-8108180cddaf',
			artifactKind: ArtifactKind.IMAGE,
			name: 'tela.png',
		},
	]

	const accessWith = (origin: ArtifactPublicOrigin) => {
		const listening = new MockArtifactLinkServer()
		listening.isListening = true
		return new ArtifactAccess(
			testBed.resolve(ArtifactRepository),
			origin,
			testBed.resolve(ArtifactLinkSigner),
			listening,
			new MockArtifactSourcePolicy(),
			testBed.resolve(LibSqlDatabaseDriver),
			testBed.resolve(LoggingService),
		)
	}

	it('a failing origin returns the items undecorated instead of throwing', async () => {
		expect(await accessWith(new ExplodingOrigin()).decorate(items, new Date())).toEqual(items)
	})

	it('no ARTIFACT item: returned as is, nothing asked of the origin', async () => {
		const plain = items.slice(0, 1)
		expect(await accessWith(new ExplodingOrigin()).decorate(plain, new Date())).toEqual(plain)
	})
})
