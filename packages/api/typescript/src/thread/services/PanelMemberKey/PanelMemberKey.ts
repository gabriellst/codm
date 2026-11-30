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
 * `personId = HMAC-SHA256(key, "person\n" + externalId)`, 128 bits in base64url (painel por pessoa —
 * `.specs/2026-11-30-painel-por-pessoa-design.md`): the SAME value for a person in every group of this
 * install, so one identification on the panel opens all of that person's groups. Same key, but a
 * domain-separated message (`"person"` is never a thread id — those are uuids), so it never collides with a `memberId`;
 * just as opaque and irreversible without the key. A person addressed by `@lid` in one group and by phone in
 * another gets two person ids — not linked, still identifiable per group.
 */
export abstract class PanelMemberKey {
	protected abstract key(): Buffer

	memberIdOf(threadId: string, externalId: string): string {
		return this.opaque(`${threadId}\n${externalId}`)
	}

	personIdOf(externalId: string): string {
		return this.opaque(`person\n${externalId}`)
	}

	private opaque(message: string): string {
		return createHmac('sha256', this.key()).update(message).digest().subarray(0, 16).toString('base64url')
	}
}
