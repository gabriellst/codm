import { z } from '@codm/core-typescript'
import { DayOfWeek, LoopScheduleKind } from '@codm/contracts-typescript/wire/enums'

export const PANEL_LOOPS_MAX = 50
export const PanelLoopScheduleSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal(LoopScheduleKind.DAILY),
		timeOfDay: z.string().regex(/^\d{2}:\d{2}$/),
		weekdays: z.array(z.enum(DayOfWeek)).min(1).max(7),
		timezone: z.string().min(1).max(64),
	}),
	z.object({ kind: z.literal(LoopScheduleKind.INTERVAL), everyMinutes: z.number().int().min(1).max(10080) }),
])
export const PanelLoopSchema = z.object({
	loopId: z.uuid(),
	/** A primeira linha não vazia do prompt, cortada em 80 (com "…"). O prompt inteiro nunca vai à nuvem. */
	title: z.string().trim().min(1).max(80),
	schedule: PanelLoopScheduleSchema,
	enabled: z.boolean(),
	nextRunAt: z.iso.datetime().optional(),
	lastFiredAt: z.iso.datetime().optional(),
})
