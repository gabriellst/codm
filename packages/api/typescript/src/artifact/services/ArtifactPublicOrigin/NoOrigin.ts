import { injectable } from 'tsyringe-neo'
import { ArtifactPublicOrigin } from './ArtifactPublicOrigin'

/** `CODM_ARTIFACT_ORIGIN=off` — there is no public origin, so no artifact ever gets a proxy URL. */
@injectable()
export class NoOrigin extends ArtifactPublicOrigin {
	async current(): Promise<URL | undefined> {
		return undefined
	}
}
