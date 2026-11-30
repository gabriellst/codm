import { injectable } from 'tsyringe-neo'
import { Handler, z, BaseError } from '@codm/core-typescript'
import type { Transaction } from '@codm/core-typescript'
import { PanelIdentityStore } from '../services/PanelIdentityStore'
import { panelDeviceTokenHash } from '../utils/panelIdentity'
import { PanelSessionTokenSchema, resolvePanelDevice } from './panelDevice'
import { PanelMemberSchema, publicPanelMember } from './SyncPanelRoster'
import type { ApplicationErrors } from '../errors'

export const GetPanelIdentityInputSchema = z.object({
	token: z.string().min(16).max(128),
	/** The per-group device cookie's value, when the browser sent one. */
	deviceToken: PanelSessionTokenSchema.optional(),
	/** The person cookie's value (painel por pessoa), when the browser sent one. */
	personToken: PanelSessionTokenSchema.optional(),
})
export const GetPanelIdentityOutputSchema = z.object({
	/** Who this browser is in this group — absent when nobody (never verified, expired, left the group, link rotated). */
	member: PanelMemberSchema.optional(),
	/**
	 * The per-group session the visitor came in with just became a PERSON session (painel por pessoa): the
	 * controller moves its token to the person cookie and clears the per-group one.
	 */
	promoted: z.boolean(),
})

/**
 * Query — who this device is on ONE group's panel (fase 2, item 6a; painel por pessoa §3). The rule is
 * `panelSessionMember`: a session opened here whose member is still on the CURRENT roster, or a person
 * session of the same owner whose person is. The name and the grant are read from that roster, never
 * frozen in the session.
 *
 * MIGRATION of the per-group sessions (painel por pessoa): a visitor identified by the group's OWN cookie
 * whose member now has a `personId` has that session promoted — the row gains the person — so a person
 * already identified sees all their groups without asking for a new code. Not when the browser already
 * holds a live person session (another owner's, say): moving this token to the person cookie would
 * silently end that one.
 */
@injectable()
export class GetPanelIdentity extends Handler<typeof GetPanelIdentityInputSchema, typeof GetPanelIdentityOutputSchema> {
	readonly name = 'get_panel_identity' as const
	readonly inputSchema = GetPanelIdentityInputSchema
	readonly outputSchema = GetPanelIdentityOutputSchema

	constructor(private readonly store: PanelIdentityStore) {
		super()
	}

	protected async handle(input: this['input'], tx?: Transaction): Promise<this['output']> {
		return this.withTransaction(tx, async tx => {
			const { group, member, session, sessionHash, via } = await resolvePanelDevice(
				this.store,
				input.token,
				{ person: input.personToken, legacy: input.deviceToken },
				tx,
			)
			if (!group) throw new BaseError<ApplicationErrors>('PANEL_NOT_FOUND', 'no panel for this link')
			if (!member || !session || !sessionHash) return { promoted: false }
			const personId = member.personId
			const promotable = via === 'legacy' && personId !== undefined && !(await this.holdsLivePerson(input.personToken, tx))
			const promoted = promotable && (session.personId === personId || (await this.store.attachPerson(sessionHash, personId, tx)))
			return { member: publicPanelMember(member), promoted }
		})
	}

	/** Whether the person cookie the browser sent still opens a live session somewhere. */
	private async holdsLivePerson(personToken: string | undefined, tx: Transaction): Promise<boolean> {
		if (!personToken) return false
		const session = await this.store.findSession(panelDeviceTokenHash(personToken), tx)
		return session !== undefined && session.expiresAt > new Date()
	}
}
