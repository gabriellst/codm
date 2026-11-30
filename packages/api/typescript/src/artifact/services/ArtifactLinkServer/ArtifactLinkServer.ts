/**
 * The public door to artifact bytes (fase 6): a listener SEPARATE from the daemon's HTTP router, bound to
 * 127.0.0.1, that the tunnel publishes. It answers one route — `GET|HEAD /a/:uuid?exp=&sig=` — and 404s
 * everything else; it never delegates to the `MainRouter`, so nothing of the unauthenticated local API is
 * reachable through the tunnel.
 *
 * `listening` is what `ArtifactAccess` asks before emitting a proxy URL: a listener that failed to bind
 * (port taken) must not hand the panel links that would only time out.
 */
export abstract class ArtifactLinkServer {
	abstract get listening(): boolean
	/** Binds. Throws on a bind failure — the lifecycle catches it so the daemon keeps booting. */
	abstract start(): Promise<void>
	abstract stop(): Promise<void>
}
