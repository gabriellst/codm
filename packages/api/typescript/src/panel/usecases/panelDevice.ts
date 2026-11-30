import type { Transaction } from '@codm/core-typescript'
import { z } from '@codm/core-typescript'
import type { PanelIdentityGroup, PanelIdentityStore, PanelMember, PanelSessionRow } from '../services/PanelIdentityStore'
import { panelDeviceTokenHash } from '../utils/panelIdentity'

/** A cookie's session token, as the panel use cases take it (`ctx.panelPerson` / `ctx.panelDevice`). */
export const PanelSessionTokenSchema = z.string().min(1).max(256)

/** The session tokens a browser presented: the person cookie's and the per-group (legacy) cookie's. */
export interface PanelDeviceTokens {
	person?: string
	legacy?: string
}

/** Which cookie identified the visitor — the legacy one is what `/me` promotes to a person session. */
export type PanelDeviceVia = keyof PanelDeviceTokens

/** The order the cookies are tried in: the person cookie first, then the group's own. */
const VIA_ORDER: readonly PanelDeviceVia[] = ['person', 'legacy']

/**
 * THE rule for "is this session someone on this group" (fase 2, item 6a; painel por pessoa §3), pure so the
 * identity read, every action and the group list apply the SAME test. Unexpired, and either
 *  - opened on this group, with its member still on the group's CURRENT roster (the per-group rule); or
 *  - a person session of the SAME owner, whose person is on the group's CURRENT roster.
 * Answers the member OF THIS GROUP — its `memberId` is what the daemon resolves an action by — with the name
 * and grant read from this roster, never from the session.
 */
export function panelSessionMember(
	session: PanelSessionRow,
	group: Pick<PanelIdentityGroup, 'threadId' | 'ownerId' | 'members'>,
	now: Date,
): PanelMember | undefined {
	if (session.expiresAt <= now) return undefined
	const sameGroup = session.threadId === group.threadId ? group.members.find(member => member.memberId === session.memberId) : undefined
	if (sameGroup) return sameGroup
	const personId = session.personId
	if (!personId || session.ownerId !== group.ownerId) return undefined
	return group.members.find(member => member.personId === personId)
}

/**
 * Who this browser is on one group's panel: the group (or nothing for an unknown token) and, when the browser
 * is someone there, that member, the session that says so (and its hash — the key an action's per-device
 * rate limit counts by), and which cookie it came from. The person cookie is tried first; when it does not
 * identify the visitor HERE (absent, expired, another owner's, a person not on this roster), the group's own
 * cookie still may.
 */
export async function resolvePanelDevice(
	store: PanelIdentityStore,
	token: string,
	tokens: PanelDeviceTokens,
	tx?: Transaction,
): Promise<{ group?: PanelIdentityGroup; member?: PanelMember; session?: PanelSessionRow; sessionHash?: string; via?: PanelDeviceVia }> {
	const group = await store.groupByToken(token, tx)
	if (!group) return {}
	const now = new Date()
	for (const via of VIA_ORDER) {
		const deviceToken = tokens[via]
		if (!deviceToken) continue
		const sessionHash = panelDeviceTokenHash(deviceToken)
		const session = await store.findSession(sessionHash, tx)
		const member = session && panelSessionMember(session, group, now)
		if (session && member) return { group, member, session, sessionHash, via }
	}
	return { group }
}
