import { injectable } from 'tsyringe-neo'
import { Controller, HttpStatusCode, z } from '@codm/core-typescript'
import { ListPanelGroups, ListPanelGroupsInputSchema, ListPanelGroupsOutputSchema } from '../usecases/ListPanelGroups'
import { PanelDeviceMiddleware } from '../middlewares'

export const ListPanelGroupsControllerInputSchema = z
	.object({
		params: ListPanelGroupsInputSchema.pick({ token: true }),
		ctx: z.object({
			panelDevice: ListPanelGroupsInputSchema.shape.deviceToken,
			panelPerson: ListPanelGroupsInputSchema.shape.personToken,
		}),
	})
	.example([{ params: { token: 'kq3pE1aV0m9xT2yR8wB5nC7dF4gH6jL1sZ0uQ3iO9eA' }, ctx: {} }])
export const ListPanelGroupsControllerOutputSchema = ListPanelGroupsOutputSchema

/**
 * PUBLIC — the groups this browser's person is on (painel por pessoa), for the switcher in the board's
 * header. Never cached: it hands out other groups' links, only to whoever is a member of them now.
 */
@injectable()
export class ListPanelGroupsController extends Controller<
	typeof ListPanelGroupsControllerInputSchema,
	typeof ListPanelGroupsControllerOutputSchema
> {
	readonly path = '/panel/g/:token/groups'
	readonly method = 'get' as const
	readonly description = "The groups this device's person is on, from its person or device cookie (public)"
	readonly inputSchema = ListPanelGroupsControllerInputSchema
	readonly outputSchema = ListPanelGroupsControllerOutputSchema
	override middlewares = [PanelDeviceMiddleware]
	constructor(private query: ListPanelGroups) {
		super()
	}
	async handle(request: this['input']): Promise<this['output']> {
		const data = await this.query.execute({
			token: request.params.token,
			deviceToken: request.ctx.panelDevice,
			personToken: request.ctx.panelPerson,
		})
		return { status: HttpStatusCode.OK, data, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } }
	}
}
