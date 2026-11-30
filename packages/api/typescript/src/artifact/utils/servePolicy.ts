import { basename } from 'node:path'
import { MimeTypeExtractor } from '@codm/core-typescript'
import { ArtifactKind } from '@codm/contracts-typescript/wire/enums'
import { type ArtifactRoots, deniedByName, insideArtifactRoots } from './artifactRoots'

/** How a browser is told to treat the bytes: show them, or save them (the `Content-Disposition` type). */
export const ArtifactDisposition = { INLINE: 'inline', ATTACHMENT: 'attachment' } as const
export type ArtifactDisposition = (typeof ArtifactDisposition)[keyof typeof ArtifactDisposition]

/**
 * How each kind reaches a viewer of the cloud panel (fase 6, spec §5).
 *   - `PROXY`: through the signed link listener — only when the file's mime (by the extension of its
 *     REALPATH) starts with `mimePrefix` (`''` = any), served with `disposition`.
 *   - `OWN_URL`: never through the listener; the panel gets the LINK's own http(s) URL (when the source
 *     shares links). The listener answers ARTIFACT_NOT_SERVABLE for it.
 */
export type ArtifactServePolicy = { route: 'PROXY'; mimePrefix: string; disposition: ArtifactDisposition } | { route: 'OWN_URL' }

/**
 * THE TABLE — one row per kind, so a new `ArtifactKind` does not compile until it says how it is served.
 * An IMAGE named `.html` is not an image: the prefix check keeps a page from riding the image door.
 * FILE is any type, but always an attachment, and the listener's `sandbox` CSP neutralizes it either way.
 */
export const ARTIFACT_SERVE_POLICY = {
	[ArtifactKind.IMAGE]: { route: 'PROXY', mimePrefix: 'image/', disposition: ArtifactDisposition.INLINE },
	[ArtifactKind.VIDEO]: { route: 'PROXY', mimePrefix: 'video/', disposition: ArtifactDisposition.INLINE },
	[ArtifactKind.AUDIO]: { route: 'PROXY', mimePrefix: 'audio/', disposition: ArtifactDisposition.INLINE },
	[ArtifactKind.FILE]: { route: 'PROXY', mimePrefix: '', disposition: ArtifactDisposition.ATTACHMENT },
	[ArtifactKind.LINK]: { route: 'OWN_URL' },
} as const satisfies Record<ArtifactKind, ArtifactServePolicy>

export type ServeDecision =
	| { servable: true; contentType: string; disposition: ArtifactDisposition; fileName: string }
	| { servable: false }

const NOT_SERVABLE: ServeDecision = { servable: false }

/**
 * Whether a file may cross the tunnel — PURE, the one judgement both the signer side (`ArtifactAccess`,
 * so the panel never gets a link that would 404) and the serving side (`ServeSignedArtifact`) apply.
 * Takes the already-resolved REALPATH: containment, deny and mime are all judged on what would be opened.
 */
export function servable(file: { kind: ArtifactKind; realPath: string }, roots: ArtifactRoots): ServeDecision {
	const policy: ArtifactServePolicy = ARTIFACT_SERVE_POLICY[file.kind]
	switch (policy.route) {
		case 'OWN_URL':
			return NOT_SERVABLE
		case 'PROXY': {
			if (!insideArtifactRoots(file.realPath, roots) || deniedByName(file.realPath)) return NOT_SERVABLE
			const contentType = MimeTypeExtractor.extractMimeType(file.realPath)
			if (!contentType.startsWith(policy.mimePrefix)) return NOT_SERVABLE
			return { servable: true, contentType, disposition: policy.disposition, fileName: basename(file.realPath) }
		}
		default: {
			const unreachable: never = policy
			return unreachable
		}
	}
}
