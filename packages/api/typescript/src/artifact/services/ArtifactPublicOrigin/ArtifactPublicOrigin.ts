/**
 * The public origin under which the cloud panel opens an artifact's signed link (fase 6) — the quick
 * tunnel's hostname, a fixed subdomain, or none.
 *
 * `undefined` is a normal answer, not an error: the tunnel is still coming up, the metrics endpoint did not
 * answer, or the source is `off`. The caller then emits no proxy URL in that round and tries again on the
 * next panel sync.
 */
export abstract class ArtifactPublicOrigin {
	abstract current(): Promise<URL | undefined>
}
