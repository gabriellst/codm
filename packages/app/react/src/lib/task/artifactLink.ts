/**
 * Whether a viewer can open an artifact, read from the timeline item's `access` (spec 2026-11-30 §4/§6): the daemon
 * attaches a signed link to its own machine (valid until `expiresAt`) or a LINK's own URL (no expiry), and re-signs
 * it on every sync. One reading for the cloud panel's tiles and its conversation chips, so they never disagree.
 *
 * - `open` — a link that still holds.
 * - `expired` — the daemon sent one, but its machine has not re-signed it in time (offline for a day, or the task
 *   left the sync).
 * - `unavailable` — no link at all: a daemon before 0.13.4, a machine with no tunnel, or a file it cannot serve.
 */
export type ArtifactLink = { state: 'open'; url: string } | { state: 'expired' } | { state: 'unavailable' }

/** The part of an ARTIFACT item this reads — the same field in the desktop's and the cloud's SDK. */
interface ArtifactAccessCarrier {
	access?: { url: string; expiresAt?: string }
}

export function artifactLinkOf(item: ArtifactAccessCarrier, now: number = Date.now()): ArtifactLink {
	const access = item.access
	if (!access) return { state: 'unavailable' }
	if (access.expiresAt !== undefined && Date.parse(access.expiresAt) <= now) return { state: 'expired' }
	return { state: 'open', url: access.url }
}

/** The URL to open, while the link holds — what a surface's `artifactHref` port answers. */
export function artifactHrefOf(item: ArtifactAccessCarrier, now: number = Date.now()): string | undefined {
	const link = artifactLinkOf(item, now)
	return link.state === 'open' ? link.url : undefined
}
