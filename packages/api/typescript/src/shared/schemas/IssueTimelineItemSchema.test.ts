import { describe, expect, it } from 'bun:test'
import { ArtifactKind, IssueTimelineItemKind } from '@codm/contracts-typescript/wire/enums'
import { ArtifactAccessSchema, IssueTimelineItemSchema, type IssueTimelineItem } from './IssueTimelineItemSchema'

/**
 * THE ARTIFACT'S ACCESS (spec 2026-11-30 §4) — how the cloud panel opens an artifact: a signed proxy URL that
 * expires, or a LINK's own URL. One declaration for the daemon that attaches it and the cloud that stores it.
 *
 * What must hold: an ARTIFACT item parses with and without `access` (daemons that never send it stay valid); a
 * LINK's access needs no expiry; only http/https cross — a `javascript:`/`data:` URL is refused, because the panel
 * puts this value in an `href`; and the object comes whole or not at all (no `access` without its `url`).
 */
const ARTIFACT = {
	kind: IssueTimelineItemKind.ARTIFACT,
	id: 'art-1',
	at: '2026-11-30T10:00:00.000Z',
	artifactId: '019e4d24-6524-7041-9e1c-8108180cde40',
	artifactKind: ArtifactKind.IMAGE,
	name: 'tela.png',
} satisfies IssueTimelineItem
const SIGNED = {
	url: 'https://a-b.trycloudflare.com/a/019e4d24-6524-7041-9e1c-8108180cde40?exp=1&sig=x',
	expiresAt: '2026-12-01T06:00:00.000Z',
}

describe('IssueTimelineItemSchema — the ARTIFACT access', () => {
	it('an ARTIFACT without access still parses, and stays without it', () => {
		const parsed = IssueTimelineItemSchema.parse(ARTIFACT)
		expect(parsed).toEqual(ARTIFACT)
	})

	it('an ARTIFACT with a signed access keeps it whole', () => {
		const parsed = IssueTimelineItemSchema.parse({ ...ARTIFACT, access: SIGNED })
		expect(parsed).toEqual({ ...ARTIFACT, access: SIGNED })
	})

	it("a LINK's access carries no expiry (the URL is not ours to expire)", () => {
		const link = { ...ARTIFACT, artifactKind: ArtifactKind.LINK, access: { url: 'http://preview.example.com/pr/12' } }
		expect(IssueTimelineItemSchema.parse(link)).toEqual(link)
	})

	it.each(['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', 'ftp://x.example.com/a'])(
		'refuses a URL that is not http/https (%s)',
		url => {
			expect(ArtifactAccessSchema.safeParse({ url }).success).toBe(false)
			expect(IssueTimelineItemSchema.safeParse({ ...ARTIFACT, access: { url } }).success).toBe(false)
		},
	)

	it('refuses an access without its url, a URL past 2048 characters, and an expiry that is not an instant', () => {
		expect(ArtifactAccessSchema.safeParse({ expiresAt: SIGNED.expiresAt }).success).toBe(false)
		expect(ArtifactAccessSchema.safeParse({ url: `https://x.example.com/${'a'.repeat(2048)}` }).success).toBe(false)
		expect(ArtifactAccessSchema.safeParse({ url: SIGNED.url, expiresAt: 'amanhã' }).success).toBe(false)
	})
})
