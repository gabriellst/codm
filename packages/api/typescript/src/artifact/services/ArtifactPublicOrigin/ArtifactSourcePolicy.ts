import { injectable } from 'tsyringe-neo'
import { CONFIGURED_ARTIFACT_ORIGIN_SOURCE } from './sources'

/**
 * The per-source exposure decisions that are not "what is the origin" — today only whether a LINK's own URL
 * may go to the cloud. A token of its own so tests can flip it without an env var.
 */
export abstract class ArtifactSourcePolicy {
	abstract readonly shareLinks: boolean
}

/** `real`: the row of `ARTIFACT_ORIGIN_SOURCES` the configured `CODM_ARTIFACT_ORIGIN` selects. */
@injectable()
export class DeclaredArtifactSourcePolicy extends ArtifactSourcePolicy {
	readonly shareLinks = CONFIGURED_ARTIFACT_ORIGIN_SOURCE.shareLinks
}

/** Tests flip it by hand; the default is `off`'s answer, so suites that do not opt in see no LINK URL. */
@injectable()
export class MockArtifactSourcePolicy extends ArtifactSourcePolicy {
	shareLinks = false
}
