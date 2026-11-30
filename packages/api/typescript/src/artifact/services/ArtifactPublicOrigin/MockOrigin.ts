import { injectable } from 'tsyringe-neo'
import { ArtifactPublicOrigin } from './ArtifactPublicOrigin'

/**
 * Tests set the origin by hand. The default is NONE — `mock`/`integration` behave like `off`, so every suite
 * that does not opt in sees the timeline exactly as before the tunnel existed.
 */
@injectable()
export class MockOrigin extends ArtifactPublicOrigin {
	origin: URL | undefined

	async current(): Promise<URL | undefined> {
		return this.origin
	}
}
