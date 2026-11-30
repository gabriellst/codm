import { injectable } from 'tsyringe-neo'
import { Handler, z, BaseError } from '@codm/core-typescript'
import { PanelIdentityStore } from '../services/PanelIdentityStore'
import { PanelSessionTokenSchema, panelSessionMember, resolvePanelDevice } from './panelDevice'
import type { ApplicationErrors } from '../errors'

export const ListPanelGroupsInputSchema = z.object({
	token: z.string().min(16).max(128),
	deviceToken: PanelSessionTokenSchema.optional(),
	personToken: PanelSessionTokenSchema.optional(),
})
export const ListPanelGroupsOutputSchema = z.object({
	/** The groups this visitor is someone on, by name — empty for a visitor who is nobody here. */
	groups: z.array(
		z.object({
			/** The group's panel link token — `/panel/g/<token>`. */
			token: z.string(),
			name: z.string(),
			/** The group of the link this list was asked through. */
			current: z.boolean(),
		}),
	),
})

/**
 * Query — the groups the visitor of this panel may switch to (painel por pessoa §4): every group of THIS
 * link's owner where the visitor's session identifies them RIGHT NOW (`panelSessionMember`, the same rule
 * the identity read and every action apply), the current one included, sorted by name.
 *
 * Nobody here → none. A per-group session (no person id — a daemon before person ids) → only this group.
 * A person session → this group plus every group of the same owner whose CURRENT roster has that person
 * (the owner's groups are read by the owner index and filtered in memory; the rosters are never queried
 * inside). The answer hands out links to other groups, so it lists only groups the visitor is a member of now.
 */
@injectable()
export class ListPanelGroups extends Handler<typeof ListPanelGroupsInputSchema, typeof ListPanelGroupsOutputSchema> {
	readonly name = 'list_panel_groups' as const
	readonly inputSchema = ListPanelGroupsInputSchema
	readonly outputSchema = ListPanelGroupsOutputSchema

	constructor(private readonly store: PanelIdentityStore) {
		super()
	}

	protected async handle(input: this['input']): Promise<this['output']> {
		const { group, session } = await resolvePanelDevice(this.store, input.token, { person: input.personToken, legacy: input.deviceToken })
		if (!group) throw new BaseError<ApplicationErrors>('PANEL_NOT_FOUND', 'no panel for this link')
		if (!session) return { groups: [] }
		const now = new Date()
		const groups = (await this.store.groupsOfOwner(group.ownerId))
			.filter(candidate => candidate.threadId === group.threadId || panelSessionMember(session, candidate, now) !== undefined)
			.map(candidate => ({ token: candidate.token, name: candidate.name, current: candidate.threadId === group.threadId }))
			.sort((a, b) => a.name.localeCompare(b.name))
		return { groups }
	}
}
