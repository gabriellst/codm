import { HttpStatusCode, registerErrorCodes } from '@codm/core-typescript'
import type { BaseDomainErrors, BaseApplicationErrors, BaseInterfaceErrors, BaseInfrastructureErrors } from '@codm/core-typescript'

export type ArtifactDomainErrors = never
export type DomainErrors = BaseDomainErrors | ArtifactDomainErrors

// THREAD_NOT_FOUND / ISSUE_NOT_FOUND are shared codes (owned by thread / issue) — re-registered here
// with the same status for per-file union↔registration parity (registerErrorCodes is idempotent).
//
// ARTIFACT_NOT_FOUND is this context's own, and it deliberately answers FOUR conditions with one
// code (see GetArtifactContent): unknown id, another owner's, another thread's, and a ref whose file
// is gone. ARTIFACT_NOT_PREVIEWABLE is the one genuinely different answer — the artifact IS yours
// and IS there, it just has no local bytes to serve (LINK).
//
// The four below are `SendArtifact`'s own ("envio de artefatos pelo canal" design, decision 6 — every
// one checked in the use case BEFORE enqueueing `deliver_channel_attachment`, never discovered by a
// failed command):
//   - ARTIFACT_FILE_MISSING (422) — `ref` no longer names a file on disk. Distinct from
//     ARTIFACT_NOT_FOUND: the ROW is real and yours, only the bytes are gone — same distinction
//     ARTIFACT_NOT_PREVIEWABLE draws for LINK, the opposite direction (bytes never existed vs. bytes
//     existed and are gone).
//   - ARTIFACT_TOO_LARGE (413) — over its kind's ceiling (IMAGE/VIDEO/AUDIO 16 MiB, FILE 64 MiB, the
//     gateway's own inbound cap).
//   - CHANNEL_MEDIA_UNSUPPORTED (409) — `ChannelSender.capabilities.media` is false.
//
// The three below are `ServeSignedArtifact`'s own (artefatos via túnel, `.specs/2026-11-30-artefatos-via-tunel-design.md`
// §5) — the answers of the public link listener, which never shows a body:
//   - ARTIFACT_LINK_INVALID (403) — the signature does not match, the `exp` is not canonical, or it
//     reaches past `now + 24h`. Checked BEFORE any row lookup, so a forged link learns nothing.
//   - ARTIFACT_LINK_EXPIRED (410) — an AUTHENTIC link whose `exp` passed. Distinct from INVALID because
//     the cure differs: the panel re-signs on its next sync, a forged link has no cure.
//   - ARTIFACT_NOT_SERVABLE (404) — the row is real, but its kind (LINK), its mime, its realpath (outside
//     the thread's workspace and `<dataDir>/media`, or inside the rest of `<dataDir>`) or the deny list
//     keeps it off the tunnel. 404 like ARTIFACT_NOT_FOUND on the wire: nothing tells the caller which.
export type ArtifactApplicationErrors =
	| 'THREAD_NOT_FOUND'
	| 'ISSUE_NOT_FOUND'
	| 'ARTIFACT_NOT_FOUND'
	| 'ARTIFACT_NOT_PREVIEWABLE'
	| 'ARTIFACT_FILE_MISSING'
	| 'ARTIFACT_TOO_LARGE'
	| 'CHANNEL_MEDIA_UNSUPPORTED'
	| 'ARTIFACT_LINK_INVALID'
	| 'ARTIFACT_LINK_EXPIRED'
	| 'ARTIFACT_NOT_SERVABLE'
export type ApplicationErrors = BaseApplicationErrors | ArtifactApplicationErrors

export type ArtifactInterfaceErrors = never
export type InterfaceErrors = BaseInterfaceErrors | ArtifactInterfaceErrors

export type ArtifactInfrastructureErrors = never
export type InfrastructureErrors = BaseInfrastructureErrors | ArtifactInfrastructureErrors

export type Errors = ApplicationErrors | DomainErrors | InfrastructureErrors | InterfaceErrors

registerErrorCodes({
	THREAD_NOT_FOUND: HttpStatusCode.NOT_FOUND,
	ISSUE_NOT_FOUND: HttpStatusCode.NOT_FOUND,
	ARTIFACT_NOT_FOUND: HttpStatusCode.NOT_FOUND,
	ARTIFACT_NOT_PREVIEWABLE: HttpStatusCode.BAD_REQUEST,
	ARTIFACT_FILE_MISSING: HttpStatusCode.UNPROCESSABLE_ENTITY,
	ARTIFACT_TOO_LARGE: HttpStatusCode.REQUEST_TOO_LONG,
	CHANNEL_MEDIA_UNSUPPORTED: HttpStatusCode.CONFLICT,
	ARTIFACT_LINK_INVALID: HttpStatusCode.FORBIDDEN,
	ARTIFACT_LINK_EXPIRED: HttpStatusCode.GONE,
	ARTIFACT_NOT_SERVABLE: HttpStatusCode.NOT_FOUND,
})
