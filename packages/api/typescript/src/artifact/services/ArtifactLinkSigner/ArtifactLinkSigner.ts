import { createHmac, timingSafeEqual } from 'node:crypto'

/** How long a signed artifact link lives at most (§3 of the tunnel spec). */
export const LINK_TTL_S = 24 * 60 * 60
/**
 * The re-signing grain. `exp = floor(now / BUCKET) * BUCKET + TTL`: the URL is STABLE inside a bucket, so
 * the panel fingerprint only changes every 6 h (or when the origin changes) — without it, every issue with
 * an artifact would be resent every 15 s. Validity left on a fresh link: between 18 h and 24 h.
 */
export const LINK_BUCKET_S = 6 * 60 * 60
/** Versioned so a future change of the signed payload can never verify an old link by accident. */
const PAYLOAD_VERSION = 'a1'
/** `exp` as the link carries it: positive integer seconds, no sign, no leading zero, no exponent. */
const CANONICAL_EXP = /^[1-9][0-9]{0,11}$/

/** What a link check concludes. `EXPIRED` is only ever said of an AUTHENTIC link. */
export const ArtifactLinkVerdict = {
	OK: 'OK',
	INVALID: 'INVALID',
	EXPIRED: 'EXPIRED',
} as const
export type ArtifactLinkVerdict = (typeof ArtifactLinkVerdict)[keyof typeof ArtifactLinkVerdict]

export interface SignedArtifactLink {
	/** `/a/<id>?exp=<seconds>&sig=<base64url>` — joined to the public origin by the caller. */
	path: string
	expiresAt: string
}

const seconds = (now: Date): number => Math.floor(now.getTime() / 1000)

/**
 * Signs and verifies the capability links the cloud panel hands out for an artifact's bytes (fase 6).
 *
 * `sig = base64url(HMAC-SHA256(key, "a1\n" + id + "\n" + exp))`. The signer and the verifier live in the
 * same process, so they share one clock (no skew to allow for). The key never leaves this machine; deleting
 * it rotates every link at once, and the next panel sync re-signs.
 *
 * The math lives HERE, in the abstract class, and only `key()` varies — the `PanelMemberKey` shape — so the
 * mock signs and verifies exactly like the real one and the bucket arithmetic is the one the tests measure.
 */
export abstract class ArtifactLinkSigner {
	protected abstract key(): Buffer

	sign(artifactId: string, now: Date): SignedArtifactLink {
		const exp = String(Math.floor(seconds(now) / LINK_BUCKET_S) * LINK_BUCKET_S + LINK_TTL_S)
		const sig = this.mac(artifactId, exp).toString('base64url')
		return {
			path: `/a/${artifactId}?exp=${exp}&sig=${sig}`,
			expiresAt: new Date(Number(exp) * 1000).toISOString(),
		}
	}

	/**
	 * The signature is checked FIRST, and the expiry only after: an expired verdict tells the caller the
	 * link was once real, and a forged link must not learn even that. A malformed `exp` or `sig` is simply
	 * INVALID — no string from the request is ever parsed past this point.
	 */
	verify(artifactId: string, exp: string, sig: string, now: Date): ArtifactLinkVerdict {
		if (!CANONICAL_EXP.test(exp)) return ArtifactLinkVerdict.INVALID
		const expected = this.mac(artifactId, exp)
		const given = Buffer.from(sig, 'base64url')
		// `timingSafeEqual` throws on a length mismatch — the length is not secret (it is the HMAC's).
		if (given.length !== expected.length || given.toString('base64url') !== sig || !timingSafeEqual(given, expected))
			return ArtifactLinkVerdict.INVALID
		const expSeconds = Number(exp)
		const nowSeconds = seconds(now)
		// A link that claims to live longer than any link this signer issues was not issued by it.
		if (expSeconds > nowSeconds + LINK_TTL_S) return ArtifactLinkVerdict.INVALID
		if (nowSeconds >= expSeconds) return ArtifactLinkVerdict.EXPIRED
		return ArtifactLinkVerdict.OK
	}

	private mac(artifactId: string, exp: string): Buffer {
		return createHmac('sha256', this.key()).update(`${PAYLOAD_VERSION}\n${artifactId}\n${exp}`).digest()
	}
}
