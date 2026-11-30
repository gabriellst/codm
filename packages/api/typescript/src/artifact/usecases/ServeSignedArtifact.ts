import { injectable } from 'tsyringe-neo'
import { BaseError, Config, Handler, LibSqlDatabaseDriver, resolveDataDir, z } from '@codm/core-typescript'
import { ArtifactRepository } from '../repositories/ArtifactRepository'
import { ArtifactLinkSigner, type ArtifactLinkVerdict } from '../services/ArtifactLinkSigner'
import { artifactRootsOf, realFileOf } from '../utils/artifactRoots'
import { ARTIFACT_SERVE_POLICY, ArtifactDisposition, servable } from '../utils/servePolicy'
import type { ApplicationErrors } from '../errors'

export const ServeSignedArtifactInputSchema = z.object({
	artifactId: z.uuid(),
	/** Raw from the query string — the signer decides whether it is canonical, so a malformed one is a 403. */
	exp: z.string(),
	sig: z.string(),
})

export const ServeSignedArtifactOutputSchema = z.object({
	/** The REALPATH that was judged — the file that is opened, never the row's raw `ref`. */
	path: z.string(),
	fileName: z.string(),
	contentType: z.string(),
	size: z.number().int().nonnegative(),
	disposition: z.enum(ArtifactDisposition),
})

/** A refused verdict, as the named error it answers with. `OK` refuses nothing. */
const VERDICT_REFUSALS = {
	OK: undefined,
	INVALID: 'ARTIFACT_LINK_INVALID',
	EXPIRED: 'ARTIFACT_LINK_EXPIRED',
} as const satisfies Record<ArtifactLinkVerdict, ApplicationErrors | undefined>

/**
 * Resolve the bytes behind ONE signed artifact link (fase 6, `.specs/2026-11-30-artefatos-via-tunel-design.md`)
 * — the only operation the public link listener performs.
 *
 * ### Order is the security
 * 1. The signature, before anything else: a forged or tampered link learns nothing, not even whether the
 *    id exists (`ARTIFACT_LINK_INVALID` 403). An authentic link past its `exp` is `ARTIFACT_LINK_EXPIRED` 410.
 * 2. The row, and only rows the panel lists — those with an issue. No row, no issue, or a ref whose file is
 *    gone: `ARTIFACT_NOT_FOUND`.
 * 3. The kind's declared route (a LINK is never proxied), then the judgement on the REALPATH (`servable`):
 *    mime, containment in the thread's own workspace or `<dataDir>/media`, deny list. Refused:
 *    `ARTIFACT_NOT_SERVABLE`.
 *
 * No string from the request ever becomes a path: the id resolves the row, and the row's `ref` is resolved
 * by `realpath` before it is judged.
 */
@injectable()
export class ServeSignedArtifact extends Handler<typeof ServeSignedArtifactInputSchema, typeof ServeSignedArtifactOutputSchema> {
	readonly name = 'serve_signed_artifact' as const
	readonly inputSchema = ServeSignedArtifactInputSchema
	readonly outputSchema = ServeSignedArtifactOutputSchema

	constructor(
		private readonly artifacts: ArtifactRepository,
		private readonly signer: ArtifactLinkSigner,
		private readonly driver: LibSqlDatabaseDriver,
	) {
		super()
	}

	protected async handle(input: this['input']): Promise<this['output']> {
		const refusal = VERDICT_REFUSALS[this.signer.verify(input.artifactId, input.exp, input.sig, new Date())]
		if (refusal !== undefined) throw new BaseError<ApplicationErrors>(refusal, `link for artifact ${input.artifactId} refused`)

		const artifact = await this.artifacts.findById(input.artifactId)
		if (!artifact?.issueId) throw new BaseError<ApplicationErrors>('ARTIFACT_NOT_FOUND', `no issue artifact ${input.artifactId}`)

		// A LINK has no bytes here at all — refused by its declared route before its `ref` is looked at.
		if (ARTIFACT_SERVE_POLICY[artifact.kind].route !== 'PROXY')
			throw new BaseError<ApplicationErrors>('ARTIFACT_NOT_SERVABLE', `artifact ${input.artifactId} is not served by proxy`)

		const file = await realFileOf(artifact.ref)
		if (!file) throw new BaseError<ApplicationErrors>('ARTIFACT_NOT_FOUND', `artifact ${input.artifactId} has no file at its ref`)

		const roots = await artifactRootsOf(this.driver, artifact.threadId, resolveDataDir(Config.env.CODM_DATA_DIR))
		const decision = servable({ kind: artifact.kind, realPath: file.realPath }, roots)
		if (!decision.servable) throw new BaseError<ApplicationErrors>('ARTIFACT_NOT_SERVABLE', `artifact ${input.artifactId} is not servable`)

		return {
			path: file.realPath,
			fileName: decision.fileName,
			contentType: decision.contentType,
			size: file.size,
			disposition: decision.disposition,
		}
	}
}
