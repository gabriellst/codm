import { createHmac } from 'node:crypto'

/**
 * How a person of a group is named to the CLOUD panel (fase 2, item 6a): an opaque id, never their
 * phone number or WhatsApp JID.
 *
 * `memberId = HMAC-SHA256(key, threadId + "\n" + externalId)`, 128 bits in base64url. Keyed with a secret
 * that never leaves this machine, so the cloud cannot reverse it or enumerate phone numbers against it;
 * scoped by the group, so the same person in two groups gets two unrelated ids. Stable for as long as
 * the key is — the daemon re-derives the `memberId → JID` map from the live roster on every run, so
 * nothing has to be stored per member.
 *
 * `personId = HMAC-SHA256(key, "person\n" + externalId)` (painel unificado por pessoa, 30/11 —
 * `.specs/2026-11-30-painel-por-pessoa-design.md`): the SAME person in every group of this install, so the
 * cloud can let someone identified in one group switch to the others they are in. Same key, its own
 * domain (`person\n`), so it never equals a `memberId`; just as opaque — no number, no JID. The owner
 * accepted that the cloud now links one (anonymous) person across their groups. A member addressed by a
 * `@lid` in one group and by phone in another is not linked (two ids) — they identify in each as before.
 */
export abstract class PanelMemberKey {
	protected abstract key(): Buffer

	memberIdOf(threadId: string, externalId: string): string {
		return this.digest(`${threadId}\n${externalId}`)
	}

	personIdOf(externalId: string): string {
		return this.digest(`person\n${externalId}`)
	}

	private digest(input: string): string {
		return createHmac('sha256', this.key()).update(input).digest().subarray(0, 16).toString('base64url')
	}
}
