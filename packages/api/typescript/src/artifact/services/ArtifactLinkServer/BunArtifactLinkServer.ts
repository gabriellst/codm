import { injectable } from 'tsyringe-neo'
import { BaseError, GlobalErrorMapper, HttpStatusCode, LoggingService } from '@codm/core-typescript'
import { ProductConfig } from '@shared/config/ProductConfig'
import { ServeSignedArtifact } from '../../usecases/ServeSignedArtifact'
import { parseRange, webStreamOf } from '../../utils/byteStream'
import { ArtifactLinkServer } from './ArtifactLinkServer'

/** The one route. The id is the only path input, and it only ever selects a row. */
const ROUTE = /^\/a\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/
const METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD'])
/** At most this long in a browser cache, and never past the link's own `exp`. */
const MAX_CACHE_S = 3600

/**
 * On EVERY response, refusals included (spec §7): no sniffing, a sandboxing CSP that neutralizes an SVG or
 * HTML that rides an attachment, and no referrer onward.
 */
const FIXED_HEADERS = {
	'X-Content-Type-Options': 'nosniff',
	'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
	'Referrer-Policy': 'no-referrer',
} as const

const bare = (status: number): Response => new Response(null, { status, headers: { ...FIXED_HEADERS, 'Cache-Control': 'no-store' } })

/**
 * The real listener: `Bun.serve` on `127.0.0.1:<CODM_ARTIFACT_PORT>` (fase 6), published by the tunnel.
 *
 * Bodyless answers only — a status and the fixed headers. A refusal says nothing about why; an unexpected
 * failure is logged WITHOUT the URL (the query carries the signature) and answers 500.
 */
@injectable()
export class BunArtifactLinkServer extends ArtifactLinkServer {
	private server: ReturnType<typeof Bun.serve> | undefined

	constructor(
		private readonly serve: ServeSignedArtifact,
		private readonly logging: LoggingService,
	) {
		super()
	}

	/** The port to bind. A method so the listener suite can bind an ephemeral one (0). */
	protected port(): number {
		return ProductConfig.env.CODM_ARTIFACT_PORT
	}

	get listening(): boolean {
		return this.server !== undefined
	}

	/** The port actually bound (differs from `port()` when that is 0). */
	get boundPort(): number | undefined {
		return this.server?.port
	}

	async start(): Promise<void> {
		this.server = Bun.serve({
			hostname: '127.0.0.1',
			port: this.port(),
			development: false,
			// EXPLICIT, and measured: with `development: false` Bun 1.4 turns SO_REUSEPORT on by default, so a
			// second daemon (or a stale one) would bind the same port SILENTLY and the kernel would split the
			// tunnel's requests between them. Off, a taken port throws, and the lifecycle logs it.
			reusePort: false,
			// Bun's default (10 s) would cut a `<video>` whose viewer paused — backpressure stops the reads, and
			// an idle socket is closed. The browser recovers with a new Range request, but needlessly.
			idleTimeout: 120,
			fetch: request => this.respond(request),
			error: () => bare(HttpStatusCode.INTERNAL_SERVER_ERROR),
		})
	}

	async stop(): Promise<void> {
		await this.server?.stop(true)
		this.server = undefined
	}

	async respond(request: Request): Promise<Response> {
		try {
			const url = new URL(request.url)
			const artifactId = ROUTE.exec(url.pathname)?.[1]
			if (!METHODS.has(request.method) || artifactId === undefined) return bare(HttpStatusCode.NOT_FOUND)

			const exp = url.searchParams.get('exp') ?? ''
			const file = await this.serve.execute({ artifactId, exp, sig: url.searchParams.get('sig') ?? '' })

			// `exp` is canonical here — the use case refused anything else.
			const maxAge = Math.max(0, Math.min(Number(exp) - Math.floor(Date.now() / 1000), MAX_CACHE_S))
			const headers = {
				...FIXED_HEADERS,
				'Content-Type': file.contentType,
				'Content-Disposition': `${file.disposition}; filename="${encodeURIComponent(file.fileName)}"`,
				'Accept-Ranges': 'bytes',
				'Cache-Control': `private, max-age=${maxAge}`,
			}
			const withBody = request.method === 'GET'

			const range = parseRange(request.headers.get('range') ?? undefined, file.size)
			if (range === 'unsatisfiable') {
				return new Response(null, {
					status: HttpStatusCode.REQUESTED_RANGE_NOT_SATISFIABLE,
					headers: { ...headers, 'Content-Range': `bytes */${file.size}` },
				})
			}
			if (range) {
				return new Response(withBody ? webStreamOf(file.path, range.start, range.end) : null, {
					status: HttpStatusCode.PARTIAL_CONTENT,
					headers: {
						...headers,
						'Content-Range': `bytes ${range.start}-${range.end}/${file.size}`,
						'Content-Length': String(range.end - range.start + 1),
					},
				})
			}
			return new Response(withBody ? webStreamOf(file.path) : null, {
				status: HttpStatusCode.OK,
				headers: { ...headers, 'Content-Length': String(file.size) },
			})
		} catch (error) {
			const status = error instanceof BaseError ? GlobalErrorMapper[error.name] : undefined
			if (status !== undefined) return bare(status)
			this.logging.warn({
				content: {
					message: 'artifact link listener failed to answer a request',
					error: error instanceof Error ? error.name : String(error),
				},
			})
			return bare(HttpStatusCode.INTERNAL_SERVER_ERROR)
		}
	}
}
