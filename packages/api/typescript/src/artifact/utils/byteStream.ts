import { createReadStream } from 'node:fs'

/**
 * The byte-serving helpers shared by the two doors that hand out an artifact's bytes: the console's
 * `GetArtifactContentController` and the tunnel's `BunArtifactLinkServer` (fase 6). Moved here verbatim
 * from the controller so the two answer `Range` the same way.
 */

/**
 * The file (or a window of it) as the web stream a `Response` body wants.
 *
 * Built by hand rather than with `Readable.toWeb`, and the reason is not style: `toWeb` returns
 * `node:stream/web`'s ReadableStream, which is not the DOM one `Response` is typed against, so
 * handing it over costs a double cast through `unknown` — the escape hatch the repo's own detector
 * flags (`universal#as-unknown`) and Non-Negotiable #1 forbids. The explicit source is cast-free AND
 * strictly better behaved: `cancel` closes the file descriptor when the browser abandons a request
 * (every video seek abandons one), and `pull`/`pause` gives the read real backpressure instead of
 * buffering a whole file into memory because the socket is slower than the disk.
 */
export function webStreamOf(path: string, start?: number, end?: number): ReadableStream<Uint8Array> {
	const file = start === undefined ? createReadStream(path) : createReadStream(path, { start, end })
	return new ReadableStream<Uint8Array>({
		start(controller) {
			file.on('data', chunk => {
				controller.enqueue(new Uint8Array(chunk as Buffer))
				// Stop reading once the consumer is saturated; `pull` resumes us.
				if ((controller.desiredSize ?? 1) <= 0) file.pause()
			})
			file.on('end', () => controller.close())
			file.on('error', error => controller.error(error))
		},
		pull() {
			file.resume()
		},
		cancel() {
			file.destroy()
		},
	})
}

export interface ByteRange {
	start: number
	end: number
}

/**
 * The ONE range form that matters here: `bytes=<first>-<last>`, with either end omittable.
 *
 * Returns `undefined` for "no range asked" (including a multi-range or non-`bytes` header, which
 * RFC 9110 lets a server answer with the whole representation), and `'unsatisfiable'` for a window
 * that starts past the end — the case that must NOT be silently widened to the whole file, because a
 * client asking for byte 10 of a 5-byte file has a bug the `416` tells it about.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | undefined {
	if (!header) return undefined
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
	if (!match) return undefined

	const [, rawStart, rawEnd] = match
	if (rawStart === '' && rawEnd === '') return undefined

	// `bytes=-N` — the LAST n bytes. N of 0 asks for nothing, which no window can express.
	if (rawStart === '') {
		const suffix = Number(rawEnd)
		if (suffix === 0) return 'unsatisfiable'
		return { start: Math.max(0, size - suffix), end: size - 1 }
	}

	const start = Number(rawStart)
	if (start >= size) return 'unsatisfiable'
	const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
	if (end < start) return 'unsatisfiable'
	return { start, end }
}
