import { injectable } from 'tsyringe-neo'
import { Handler, z, BaseError } from '@codm/core-typescript'
import type { Transaction } from '@codm/core-typescript'
import { PanelIdentityStore } from '../services/PanelIdentityStore'
import { panelDeviceTokenHash } from '../utils/panelIdentity'
import { PanelSessionTokenSchema, panelSessionMember } from './panelDevice'
import type { ApplicationErrors } from '../errors'

export const ForgetPanelDeviceInputSchema = z.object({
	token: z.string().min(16).max(128),
	deviceToken: PanelSessionTokenSchema.optional(),
	personToken: PanelSessionTokenSchema.optional(),
})
export const ForgetPanelDeviceOutputSchema = z.void()

/**
 * "Sair" (fase 2, item 6a) — this browser stops being anyone on this group's panel. Idempotent.
 *
 * Each session the browser presented that identifies it HERE (`panelSessionMember`) is deleted — a person
 * session included, so leaving one group leaves all of them at once (painel por pessoa). A session that is
 * nobody here is left alone: another group's link cannot end a device's session elsewhere. The controller
 * clears both cookies either way.
 */
@injectable()
export class ForgetPanelDevice extends Handler<typeof ForgetPanelDeviceInputSchema, typeof ForgetPanelDeviceOutputSchema> {
	readonly name = 'forget_panel_device' as const
	readonly inputSchema = ForgetPanelDeviceInputSchema
	readonly outputSchema = ForgetPanelDeviceOutputSchema

	constructor(private readonly store: PanelIdentityStore) {
		super()
	}

	protected async handle(input: this['input'], tx?: Transaction): Promise<void> {
		const group = await this.store.groupByToken(input.token, tx)
		if (!group) throw new BaseError<ApplicationErrors>('PANEL_NOT_FOUND', 'no panel for this link')
		const now = new Date()
		for (const deviceToken of [input.personToken, input.deviceToken]) {
			if (!deviceToken) continue
			const tokenHash = panelDeviceTokenHash(deviceToken)
			const session = await this.store.findSession(tokenHash, tx)
			if (session && panelSessionMember(session, group, now)) await this.store.deleteSession(tokenHash, tx)
		}
	}
}
