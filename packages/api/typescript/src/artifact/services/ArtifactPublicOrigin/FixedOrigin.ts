import { injectable } from 'tsyringe-neo'
import { ProductConfig } from '@shared/config/ProductConfig'
import { ArtifactPublicOrigin } from './ArtifactPublicOrigin'

/**
 * `CODM_ARTIFACT_ORIGIN=fixed` — a subdomain of the operator's own in front of the listener, from
 * `CODM_ARTIFACT_PUBLIC_URL` (https only, enforced by the config schema). Reduced to its origin: a path
 * in the env would otherwise be silently prepended to every link. Unset → no origin, like `off`.
 */
@injectable()
export class FixedOrigin extends ArtifactPublicOrigin {
	async current(): Promise<URL | undefined> {
		const configured = ProductConfig.env.CODM_ARTIFACT_PUBLIC_URL
		return configured === undefined ? undefined : new URL(new URL(configured).origin)
	}
}
