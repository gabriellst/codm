import { z } from '@codm/core-typescript'
import { DayOfWeek, LoopScheduleKind } from '@codm/contracts-typescript/wire/enums'
import type Z from 'zod'

/**
 * A group's loop as the CLOUD panel shows it (N9, `.specs/2026-12-04-loops-no-painel-design.md`) — the strip of
 * "Loops ativos" above the board. Rides the daemon's roster pull (`PUT /panel/roster`), one list per group.
 *
 * Byte-identical on main (the cloud) and on the 0.13 desktop line: three parties speak it (the daemon that
 * sends it, the cloud that stores it, the page that renders it), one declaration.
 */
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
export type PanelLoopSchedule = Z.output<typeof PanelLoopScheduleSchema>

export const PanelLoopSchema = z.object({
	loopId: z.uuid(),
	/** The first non-empty line of the prompt, cut to 80 (with "…"). The whole prompt never reaches the cloud. */
	title: z.string().trim().min(1).max(80),
	schedule: PanelLoopScheduleSchema,
	enabled: z.boolean(),
	nextRunAt: z.iso.datetime().optional(),
	lastFiredAt: z.iso.datetime().optional(),
})
export type PanelLoop = Z.output<typeof PanelLoopSchema>
