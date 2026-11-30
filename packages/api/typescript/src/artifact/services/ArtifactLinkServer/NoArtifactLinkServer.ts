import { injectable } from 'tsyringe-neo'
import { ArtifactLinkServer } from './ArtifactLinkServer'

/** `CODM_ARTIFACT_ORIGIN=off` — no listener is ever bound, so the port stays closed. */
@injectable()
export class NoArtifactLinkServer extends ArtifactLinkServer {
	readonly listening = false

	async start(): Promise<void> {
		// Nothing to bind.
	}

	async stop(): Promise<void> {
		// Nothing bound.
	}
}
