import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArtifactLinkVerdict, LINK_BUCKET_S, LINK_TTL_S } from './ArtifactLinkSigner'
import { HmacArtifactLinkSigner } from './HmacArtifactLinkSigner'
import { MockArtifactLinkSigner } from './MockArtifactLinkSigner'

const ID = '019e4d24-6524-7041-9e1c-8108180cddaf'
/** A bucket boundary, so "inside the bucket" and "next bucket" are exact. */
const BUCKET_START = new Date(Math.ceil(Date.UTC(2026, 10, 30, 12) / 1000 / LINK_BUCKET_S) * LINK_BUCKET_S * 1000)
const at = (offsetSeconds: number): Date => new Date(BUCKET_START.getTime() + offsetSeconds * 1000)

const partsOf = (path: string): { exp: string; sig: string } => {
	const url = new URL(path, 'https://x.test')
	return { exp: url.searchParams.get('exp') ?? '', sig: url.searchParams.get('sig') ?? '' }
}

/**
 * The capability link (fase 6, spec §5/§7). Falsifiers: compare signatures with `===` on differently-sized
 * input and the short-sig case throws instead of answering INVALID; drop the bucket (exp = now + 24h) and
 * two signs in the same bucket stop producing the same URL; check expiry before the signature and a forged
 * link learns EXPIRED.
 */
describe('ArtifactLinkSigner', () => {
	const signer = new MockArtifactLinkSigner()

	it('sign → verify is OK, and the path carries exp/sig for exactly this id', () => {
		const link = signer.sign(ID, at(10))
		expect(link.path.startsWith(`/a/${ID}?exp=`)).toBe(true)
		const { exp, sig } = partsOf(link.path)
		expect(signer.verify(ID, exp, sig, at(10))).toBe(ArtifactLinkVerdict.OK)
		expect(signer.verify('019e4d24-6524-7041-9e1c-8108180cddae', exp, sig, at(10))).toBe(ArtifactLinkVerdict.INVALID)
	})

	it('exp is the bucket start + 24h: the same URL all through the bucket, a new one after it', () => {
		const first = signer.sign(ID, at(0))
		const later = signer.sign(ID, at(LINK_BUCKET_S - 1))
		const next = signer.sign(ID, at(LINK_BUCKET_S))
		expect(later.path).toBe(first.path)
		expect(next.path).not.toBe(first.path)
		expect(first.expiresAt).toBe(new Date(BUCKET_START.getTime() + LINK_TTL_S * 1000).toISOString())
	})

	it('one flipped bit, a truncated sig, or a non-canonical exp are INVALID', () => {
		const { exp, sig } = partsOf(signer.sign(ID, at(0)).path)
		const raw = Buffer.from(sig, 'base64url')
		raw[0] = (raw[0] ?? 0) ^ 1
		expect(signer.verify(ID, exp, raw.toString('base64url'), at(0))).toBe(ArtifactLinkVerdict.INVALID)
		expect(signer.verify(ID, exp, sig.slice(0, 10), at(0))).toBe(ArtifactLinkVerdict.INVALID)
		expect(signer.verify(ID, exp, '', at(0))).toBe(ArtifactLinkVerdict.INVALID)
		expect(signer.verify(ID, `0${exp}`, sig, at(0))).toBe(ArtifactLinkVerdict.INVALID)
		expect(signer.verify(ID, `${exp}.0`, sig, at(0))).toBe(ArtifactLinkVerdict.INVALID)
	})

	it('an authentic link past its exp is EXPIRED; a forged one past its exp stays INVALID', () => {
		const { exp, sig } = partsOf(signer.sign(ID, at(0)).path)
		const after = new Date(Number(exp) * 1000)
		expect(signer.verify(ID, exp, sig, after)).toBe(ArtifactLinkVerdict.EXPIRED)
		expect(signer.verify(ID, exp, `${sig.slice(0, -2)}AA`, after)).toBe(ArtifactLinkVerdict.INVALID)
	})

	it('an exp beyond now + 24h is INVALID even when correctly signed (no link lives longer than the TTL)', () => {
		// Signed "in the future": a correct MAC over an exp this signer would never issue at `now`.
		const { exp, sig } = partsOf(signer.sign(ID, at(LINK_BUCKET_S * 2)).path)
		expect(signer.verify(ID, exp, sig, at(0))).toBe(ArtifactLinkVerdict.INVALID)
	})

	it('a different key does not verify', () => {
		class OtherKey extends MockArtifactLinkSigner {
			protected override key(): Buffer {
				return Buffer.alloc(32, 1)
			}
		}
		const { exp, sig } = partsOf(signer.sign(ID, at(0)).path)
		expect(new OtherKey().verify(ID, exp, sig, at(0))).toBe(ArtifactLinkVerdict.INVALID)
	})
})

describe('HmacArtifactLinkSigner — the key file', () => {
	const scratch = mkdtempSync(join(tmpdir(), 'artifact-link-key-'))
	class ScratchSigner extends HmacArtifactLinkSigner {
		protected override dataDir(): string {
			return scratch
		}
	}
	afterAll(() => rmSync(scratch, { recursive: true, force: true }))

	it('creates 32 random bytes at 0600 once, and a second instance reads the same key', () => {
		const first = new ScratchSigner()
		const { exp, sig } = partsOf(first.sign(ID, at(0)).path)
		const keyPath = join(scratch, 'artifact-link.key')
		expect(readFileSync(keyPath).length).toBe(32)
		expect(statSync(keyPath).mode & 0o777).toBe(0o600)
		expect(new ScratchSigner().verify(ID, exp, sig, at(0))).toBe(ArtifactLinkVerdict.OK)
	})
})
