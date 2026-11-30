import { injectable } from 'tsyringe-neo'
import { ArtifactLinkSigner } from './ArtifactLinkSigner'

/** A fixed key for tests — no file under the data dir. Signs and verifies with the real math. */
@injectable()
export class MockArtifactLinkSigner extends ArtifactLinkSigner {
	private readonly fixed = Buffer.alloc(32, 9)

	protected key(): Buffer {
		return this.fixed
	}
}
