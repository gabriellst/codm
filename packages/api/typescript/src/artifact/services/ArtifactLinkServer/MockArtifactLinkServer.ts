import { injectable } from 'tsyringe-neo'
import { ArtifactLinkServer } from './ArtifactLinkServer'

/**
 * Tests never bind a port through DI (the listener suite builds its own on port 0). `listening` is set by
 * hand; the default is NOT listening, so suites that do not opt in behave like `off`.
 */
@injectable()
export class MockArtifactLinkServer extends ArtifactLinkServer {
	isListening = false

	get listening(): boolean {
		return this.isListening
	}

	async start(): Promise<void> {
		// Nothing to bind.
	}

	async stop(): Promise<void> {
		// Nothing bound.
	}
}
