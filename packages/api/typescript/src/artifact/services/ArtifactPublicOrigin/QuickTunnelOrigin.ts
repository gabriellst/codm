import { injectable } from 'tsyringe-neo'
import { z } from '@codm/core-typescript'
import { ProductConfig } from '@shared/config/ProductConfig'
import { ArtifactPublicOrigin } from './ArtifactPublicOrigin'

/**
 * What `cloudflared --metrics <addr>` answers on `GET /quicktunnel`: `{"hostname":"<raw>"}` (verified in
 * cloudflared's `metrics/metrics.go`). The raw value is INFERRED to come without a scheme, so both forms
 * are accepted — and only https: a quick tunnel is always https, and anything else is not one.
 * `""` (tunnel still coming up) parses as neither and yields no origin.
 */
const QuickTunnelResponseSchema = z.object({
	hostname: z.union([z.url({ protocol: /^https$/ }), z.hostname().transform(host => `https://${host}`)]),
})

/** How long one answer is trusted. The hostname only changes when cloudflared restarts. */
const CACHE_MS = 30_000
/** The metrics endpoint is on loopback; anything slower than this is a tunnel that is not there. */
const TIMEOUT_MS = 2_000

/**
 * `CODM_ARTIFACT_ORIGIN=quick_tunnel` — the origin is whatever hostname the local cloudflared quick tunnel
 * got this time (`https://<random>.trycloudflare.com`, new on every cloudflared restart).
 *
 * Only a SUCCESS is cached: a failure (connection refused, 500, timeout, `""`) answers `undefined` now and
 * asks again on the next call, so a tunnel that comes up is picked up on the next panel sync.
 */
@injectable()
export class QuickTunnelOrigin extends ArtifactPublicOrigin {
	private cached: { origin: URL; until: number } | undefined

	/** The metrics base URL. A method so the test can point it at a stub. */
	protected metricsUrl(): string {
		return ProductConfig.env.CODM_ARTIFACT_TUNNEL_METRICS_URL
	}

	/** A method so the timeout test does not wait two real seconds. */
	protected timeoutMs(): number {
		return TIMEOUT_MS
	}

	async current(): Promise<URL | undefined> {
		const now = Date.now()
		if (this.cached && this.cached.until > now) return this.cached.origin

		const origin = await this.ask()
		this.cached = origin === undefined ? undefined : { origin, until: now + CACHE_MS }
		return origin
	}

	private async ask(): Promise<URL | undefined> {
		try {
			const response = await fetch(new URL('/quicktunnel', this.metricsUrl()), { signal: AbortSignal.timeout(this.timeoutMs()) })
			if (!response.ok) return undefined
			const parsed = QuickTunnelResponseSchema.safeParse(await response.json())
			return parsed.success ? new URL(new URL(parsed.data.hostname).origin) : undefined
		} catch {
			// Refused, timed out, or not JSON: no tunnel this round.
			return undefined
		}
	}
}
