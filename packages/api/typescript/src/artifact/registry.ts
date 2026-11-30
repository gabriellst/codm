// Per-env DI bindings for the artifact (BC6 Artifact Registry) context.
import './errors' // Side-effect: registers this context's error codes with the framework runtime registry.

import { type InstanceRegistry, expandBindings } from '@codm/core-typescript'
import { ArtifactRepository, LibSqlArtifactRepository, MockArtifactRepository } from './repositories/ArtifactRepository'
import { MediaStore, DiskMediaStore, MockMediaStore } from './services/MediaStore'
import { ArtifactAccess } from './services/ArtifactAccess'
import { ArtifactLinkSigner, HmacArtifactLinkSigner, MockArtifactLinkSigner } from './services/ArtifactLinkSigner'
import { ArtifactLinkServer, MockArtifactLinkServer } from './services/ArtifactLinkServer'
import {
	ArtifactPublicOrigin,
	ArtifactSourcePolicy,
	CONFIGURED_ARTIFACT_ORIGIN_SOURCE,
	DeclaredArtifactSourcePolicy,
	MockArtifactSourcePolicy,
	MockOrigin,
} from './services/ArtifactPublicOrigin'

export const INSTANCE_REGISTRY: InstanceRegistry = expandBindings([
	{ token: ArtifactRepository, mock: MockArtifactRepository, real: LibSqlArtifactRepository },
	// `SendArtifact` stages bytes under `CODM_DATA_DIR/media` before enqueueing delivery — real disk
	// I/O in `real` only, same posture as `ContactAvatarStore` (the directory defaults to the
	// operator's actual home, so no test may touch it).
	{ token: MediaStore, mock: MockMediaStore, integration: MockMediaStore, real: DiskMediaStore },
	// ARTEFATOS VIA TÚNEL (fase 6). The link key is a file under the operator's data dir — `real` only, the
	// `FilePanelMemberKey` posture; tests sign with a fixed key and the same math.
	{ token: ArtifactLinkSigner, mock: MockArtifactLinkSigner, integration: MockArtifactLinkSigner, real: HmacArtifactLinkSigner },
	// The public origin and the source's exposure policy are a LOOKUP of `CODM_ARTIFACT_ORIGIN` in
	// `ARTIFACT_ORIGIN_SOURCES` — no branch on the value. Tests start as `off` (no origin, no LINK sharing)
	// and opt in by setting the mocks.
	{ token: ArtifactPublicOrigin, mock: MockOrigin, integration: MockOrigin, real: CONFIGURED_ARTIFACT_ORIGIN_SOURCE.origin },
	// The public listener: `off` → nothing bound, otherwise `Bun.serve` on 127.0.0.1 (same table lookup).
	// Tests never bind through DI — the listener suite builds its own on an ephemeral port.
	{
		token: ArtifactLinkServer,
		mock: MockArtifactLinkServer,
		integration: MockArtifactLinkServer,
		real: CONFIGURED_ARTIFACT_ORIGIN_SOURCE.server,
	},
	// The panel publisher's door to the above (issue → artifact): one decorator, the same in every env —
	// what varies is the tokens it composes.
	{ token: ArtifactAccess, mock: ArtifactAccess, real: ArtifactAccess },
	{
		token: ArtifactSourcePolicy,
		mock: MockArtifactSourcePolicy,
		integration: MockArtifactSourcePolicy,
		real: DeclaredArtifactSourcePolicy,
	},
])
