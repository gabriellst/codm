import { injectable } from 'tsyringe-neo'
import { Config, LibSqlDatabaseDriver, LoggingService, resolveDataDir } from '@codm/core-typescript'
import { IssueTimelineItemKind } from '@codm/contracts-typescript/wire/enums'
import { type ArtifactAccess as ArtifactAccessShape, ArtifactAccessSchema, type IssueTimelineItem } from '@shared/schemas'
import type { Artifact } from '../../entities/Artifact'
import { ArtifactRepository } from '../../repositories/ArtifactRepository'
import { type ArtifactRoots, artifactRootsOf, realFileOf } from '../../utils/artifactRoots'
import { ARTIFACT_SERVE_POLICY, type ArtifactServePolicy, servable } from '../../utils/servePolicy'
import { ArtifactLinkServer } from '../ArtifactLinkServer'
import { ArtifactLinkSigner, type SignedArtifactLink } from '../ArtifactLinkSigner'
import { ArtifactPublicOrigin, ArtifactSourcePolicy } from '../ArtifactPublicOrigin'

/** What one decoration round knows — read ONCE per `decorate`, not per item. */
interface AccessRound {
	/** The public origin — only when the listener is actually up, so no link would just time out. */
	origin: URL | undefined
	shareLinks: boolean
	sign: (artifactId: string) => SignedArtifactLink
	/** Roots per thread, memoized for the round (the items of an issue share one thread). */
	rootsOf: (threadId: string) => Promise<ArtifactRoots>
}

type AccessBuilder = (artifact: Artifact, round: AccessRound) => Promise<ArtifactAccessShape | undefined>

/**
 * One builder per serve route of `ARTIFACT_SERVE_POLICY`, dispatched by lookup — never an `if` on the kind.
 *   - `OWN_URL` (LINK): its own `ref`, only when the configured source shares links. Whether it is http(s)
 *     at all is the schema's call in `decorate`, not this builder's.
 *   - `PROXY`: a signed URL on the public origin, only when the file is servable — the same judgement the
 *     listener applies, so the panel never gets a link that would 404.
 */
const ACCESS_BY_ROUTE: Record<ArtifactServePolicy['route'], AccessBuilder> = {
	OWN_URL: async (artifact, round) => (round.shareLinks ? { url: artifact.ref } : undefined),
	PROXY: async (artifact, round) => {
		if (round.origin === undefined) return undefined
		const file = await realFileOf(artifact.ref)
		if (file === undefined) return undefined
		const roots = await round.rootsOf(artifact.threadId)
		if (!servable({ kind: artifact.kind, realPath: file.realPath }, roots).servable) return undefined
		const signed = round.sign(artifact.id.value)
		return { url: new URL(signed.path, round.origin).toString(), expiresAt: signed.expiresAt }
	},
}

/**
 * Where a viewer of the CLOUD panel opens each artifact of an issue timeline (fase 6,
 * `.specs/2026-11-30-artefatos-via-tunel-design.md` §3/§5) — attached as the ARTIFACT item's `access`.
 *
 * Called by the panel publisher BEFORE the fingerprint, so a link that changes (new 6 h bucket, new tunnel
 * hostname) resends the issue, and one that does not, does not. `assembleIssueTimeline` stays untouched:
 * the console never sees a URL.
 *
 * ### Total, and free when off
 * - No ARTIFACT item, or a source that neither serves nor shares links → the items go back as they came,
 *   before any read.
 * - Every `access` is validated with the SAME `ArtifactAccessSchema` the cloud parses with, and attached
 *   only if it passes: one bad value (a `javascript:` LINK) would otherwise fail the whole sync with a
 *   VALIDATION_ERROR and freeze the panel.
 * - Any failure (database, filesystem, origin) → the items go back undecorated and a warning is logged.
 *   The sync never breaks over a link.
 */
@injectable()
export class ArtifactAccess {
	constructor(
		private readonly artifacts: ArtifactRepository,
		private readonly origin: ArtifactPublicOrigin,
		private readonly signer: ArtifactLinkSigner,
		private readonly server: ArtifactLinkServer,
		private readonly policy: ArtifactSourcePolicy,
		private readonly driver: LibSqlDatabaseDriver,
		private readonly logging: LoggingService,
	) {}

	async decorate(items: readonly IssueTimelineItem[], now: Date): Promise<IssueTimelineItem[]> {
		const artifactIds = items.flatMap(item => (item.kind === IssueTimelineItemKind.ARTIFACT ? [item.artifactId] : []))
		if (artifactIds.length === 0) return [...items]
		try {
			const origin = this.server.listening ? await this.origin.current() : undefined
			if (origin === undefined && !this.policy.shareLinks) return [...items]

			const rows = new Map((await this.artifacts.findByIds(artifactIds)).map(row => [row.id.value, row]))
			const dataDir = resolveDataDir(Config.env.CODM_DATA_DIR)
			const roots = new Map<string, Promise<ArtifactRoots>>()
			const round: AccessRound = {
				origin,
				shareLinks: this.policy.shareLinks,
				sign: artifactId => this.signer.sign(artifactId, now),
				rootsOf: threadId => {
					const known = roots.get(threadId) ?? artifactRootsOf(this.driver, threadId, dataDir)
					roots.set(threadId, known)
					return known
				},
			}

			const decorated: IssueTimelineItem[] = []
			for (const item of items) {
				const artifact = item.kind === IssueTimelineItemKind.ARTIFACT ? rows.get(item.artifactId) : undefined
				const candidate = artifact ? await ACCESS_BY_ROUTE[ARTIFACT_SERVE_POLICY[artifact.kind].route](artifact, round) : undefined
				const access = candidate === undefined ? undefined : ArtifactAccessSchema.safeParse(candidate)
				decorated.push(item.kind === IssueTimelineItemKind.ARTIFACT && access?.success ? { ...item, access: access.data } : item)
			}
			return decorated
		} catch (error) {
			this.logging.warn({
				content: {
					message: 'artifact access links skipped this round — the panel sync goes on without them',
					error: error instanceof Error ? error.message : String(error),
				},
			})
			return [...items]
		}
	}
}
