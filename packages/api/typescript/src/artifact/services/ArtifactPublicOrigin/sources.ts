import type { ArtifactOriginSource } from '@shared/config/ProductConfig'
import { ProductConfig } from '@shared/config/ProductConfig'
import { type ArtifactLinkServer, BunArtifactLinkServer, NoArtifactLinkServer } from '../ArtifactLinkServer'
import type { ArtifactPublicOrigin } from './ArtifactPublicOrigin'
import { FixedOrigin } from './FixedOrigin'
import { NoOrigin } from './NoOrigin'
import { QuickTunnelOrigin } from './QuickTunnelOrigin'

export interface ArtifactOriginSourceDecl {
	/** Who answers "what is the public origin now". */
	origin: new (
		...args: never[]
	) => ArtifactPublicOrigin
	/**
	 * Who serves the bytes. `off` binds nothing (the port stays closed); the others bind the real listener.
	 * The spec's `serves: boolean`, as the class to bind — so the registry looks it up instead of branching.
	 */
	server: new (
		...args: never[]
	) => ArtifactLinkServer
	/**
	 * Whether a LINK artifact's own `ref` (an http/https URL an agent wrote down) goes to the cloud panel.
	 * A change of exposure, so it is declared per source and `off` says no: with the default, no 0.13.4
	 * install starts sending LINK URLs to the cloud.
	 */
	shareLinks: boolean
}

/**
 * WHAT EACH VALUE OF `CODM_ARTIFACT_ORIGIN` TURNS ON — the whole decision, as data (spec §5, NN5). The
 * registry's `real` column looks the row up by the env value; nothing anywhere asks `if (source === …)`.
 * `Record<ArtifactOriginSource, …>` makes a new source value a compile error until it has a row here.
 */
export const ARTIFACT_ORIGIN_SOURCES = {
	off: { origin: NoOrigin, server: NoArtifactLinkServer, shareLinks: false },
	quick_tunnel: { origin: QuickTunnelOrigin, server: BunArtifactLinkServer, shareLinks: true },
	fixed: { origin: FixedOrigin, server: BunArtifactLinkServer, shareLinks: true },
} as const satisfies Record<ArtifactOriginSource, ArtifactOriginSourceDecl>

/** The row this process runs with — read once, from the typed config. */
export const CONFIGURED_ARTIFACT_ORIGIN_SOURCE: ArtifactOriginSourceDecl = ARTIFACT_ORIGIN_SOURCES[ProductConfig.env.CODM_ARTIFACT_ORIGIN]
