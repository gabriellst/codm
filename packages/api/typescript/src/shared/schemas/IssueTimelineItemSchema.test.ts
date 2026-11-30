import { describe, expect, it } from 'bun:test'
import { ArtifactKind, IssueTimelineItemKind } from '@codm/contracts-typescript/wire/enums'
import { ArtifactAccessSchema, IssueTimelineItemSchema } from './IssueTimelineItemSchema'

/**
 * The ARTIFACT member's optional `access` (fase 6, `.specs/2026-11-30-artefatos-via-tunel-design.md` §4).
 *
 * Falsifier: loosen `url` to `z.string()` and the `javascript:` / `data:` cases parse — and a daemon that
 * sent one would freeze the whole panel sync with a VALIDATION_ERROR on the cloud.
 */
describe('IssueTimelineItemSchema — ARTIFACT access', () => {
	const artifact = {
		kind: IssueTimelineItemKind.ARTIFACT,
		id: '019e4d24-6524-7041-9e1c-8108180cddaf',
		at: '2026-11-30T12:00:00.000Z',
		artifactId: '019e4d24-6524-7041-9e1c-8108180cddaf',
		artifactKind: ArtifactKind.IMAGE,
		name: 'tela.png',
	}

	it('parses without access (rows and daemons from before it stay valid)', () => {
		expect(IssueTimelineItemSchema.safeParse(artifact).success).toBe(true)
	})

	it('parses a signed proxy access and a LINK access without expiry', () => {
		const signed = {
			url: 'https://a-b.trycloudflare.com/a/019e4d24-6524-7041-9e1c-8108180cddaf?exp=1&sig=x',
			expiresAt: '2026-12-01T12:00:00.000Z',
		}
		expect(IssueTimelineItemSchema.safeParse({ ...artifact, access: signed }).success).toBe(true)
		expect(
			IssueTimelineItemSchema.safeParse({ ...artifact, artifactKind: ArtifactKind.LINK, access: { url: 'http://example.com/x' } }).success,
		).toBe(true)
	})

	it('rejects a non-http(s) url and a non-ISO expiry', () => {
		expect(ArtifactAccessSchema.safeParse({ url: 'javascript:alert(1)' }).success).toBe(false)
		expect(ArtifactAccessSchema.safeParse({ url: 'data:text/html,x' }).success).toBe(false)
		expect(ArtifactAccessSchema.safeParse({ url: 'file:///etc/passwd' }).success).toBe(false)
		expect(ArtifactAccessSchema.safeParse({ url: 'https://x.test/a', expiresAt: 'amanhã' }).success).toBe(false)
		expect(IssueTimelineItemSchema.safeParse({ ...artifact, access: { url: 'javascript:x' } }).success).toBe(false)
	})

	it('rejects a url over 2048 characters', () => {
		expect(ArtifactAccessSchema.safeParse({ url: `https://x.test/${'a'.repeat(2048)}` }).success).toBe(false)
	})
})
