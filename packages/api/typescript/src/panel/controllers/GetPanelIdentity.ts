import { injectable } from 'tsyringe-neo'
import { Controller, HttpStatusCode, z } from '@codm/core-typescript'
import { GetPanelIdentity, GetPanelIdentityInputSchema, GetPanelIdentityOutputSchema } from '../usecases/GetPanelIdentity'
import { PanelDeviceMiddleware } from '../middlewares'
import { panelCookieResponse, panelDeviceCookie, panelPersonCookie } from '../utils/panelIdentity'

export const GetPanelIdentityControllerInputSchema = z
	.object({
		params: GetPanelIdentityInputSchema.pick({ token: true }),
		ctx: z.object({
			panelDevice: GetPanelIdentityInputSchema.shape.deviceToken,
			panelPerson: GetPanelIdentityInputSchema.shape.personToken,
		}),
	})
	.example([{ params: { token: 'kq3pE1aV0m9xT2yR8wB5nC7dF4gH6jL1sZ0uQ3iO9eA' }, ctx: {} }])
// Whether a session was promoted is the cookies' business, not the page's.
export const GetPanelIdentityControllerOutputSchema = GetPanelIdentityOutputSchema.pick({ member: true })

/**
 * PUBLIC — who this browser is on this group's panel (from its person or device cookie), or nobody. When
 * the group's own cookie identified a person who now has a person id, the answer also moves that session
 * to the person cookie (same token) and clears the group's cookie (painel por pessoa).
 */
@injectable()
export class GetPanelIdentityController extends Controller<
	typeof GetPanelIdentityControllerInputSchema,
	typeof GetPanelIdentityControllerOutputSchema
> {
	readonly path = '/panel/g/:token/me'
	readonly method = 'get' as const
	readonly description = "Who this device is on a group's panel, from its person or device cookie (public)"
	readonly inputSchema = GetPanelIdentityControllerInputSchema
	readonly outputSchema = GetPanelIdentityControllerOutputSchema
	override middlewares = [PanelDeviceMiddleware]
	constructor(private query: GetPanelIdentity) {
		super()
	}
	async handle(request: this['input']): Promise<this['output']> {
		const { token } = request.params
		const deviceToken = request.ctx.panelDevice
		const { member, promoted } = await this.query.execute({ token, deviceToken, personToken: request.ctx.panelPerson })
		const data = { member }
		if (promoted && deviceToken) {
			return this.rawResponse(panelCookieResponse(HttpStatusCode.OK, data, [panelPersonCookie(deviceToken), panelDeviceCookie(token)]))
		}
		return { status: HttpStatusCode.OK, data, headers: { 'Cache-Control': 'no-store' } }
	}
}
