import { LoopScheduleKind } from '@codm/contracts-typescript/wire/enums'
import type Z from 'zod'
import type { PanelLoopSchema, PanelLoopScheduleSchema } from '@shared/schemas'
import type { Loop } from '../entities/Loop'
import type { LoopSchedule } from '../objects/LoopSchedule'

/** A loop as the panel receives it — the type of the shared wire schema (kept out of that file so it stays byte-identical to the cloud's). */
export type PanelLoop = Z.output<typeof PanelLoopSchema>
export type PanelLoopSchedule = Z.output<typeof PanelLoopScheduleSchema>

/** The longest title the panel shows (`PanelLoopSchema.title`). */
export const PANEL_LOOP_TITLE_MAX = 80

/**
 * A loop's name on the panel — its prompt's first non-empty line, cut to 80 with "…". A loop has no title of its
 * own on this line, and the WHOLE prompt (instructions, sometimes hundreds of characters) never goes to the cloud.
 */
export function panelLoopTitle(prompt: string): string {
	const line = prompt
		.split('\n')
		.map(part => part.trim())
		.find(part => part.length > 0)
	const title = line ?? prompt.trim()
	return title.length > PANEL_LOOP_TITLE_MAX ? `${title.slice(0, PANEL_LOOP_TITLE_MAX - 1).trimEnd()}…` : title
}

/** The wire member of a schedule — exactly the fields `PanelLoopScheduleSchema` declares, nothing else. */
export function panelLoopScheduleOf(schedule: LoopSchedule): PanelLoopSchedule {
	switch (schedule.kind) {
		case LoopScheduleKind.DAILY:
			return { kind: LoopScheduleKind.DAILY, timeOfDay: schedule.timeOfDay, weekdays: [...schedule.weekdays], timezone: schedule.timezone }
		case LoopScheduleKind.INTERVAL:
			return { kind: LoopScheduleKind.INTERVAL, everyMinutes: schedule.everyMinutes }
		default: {
			const exhaustive: never = schedule
			throw new Error(`unknown loop schedule kind: ${JSON.stringify(exhaustive)}`)
		}
	}
}

/** One loop as the panel's "Loops ativos" strip shows it (N9). */
export function panelLoopOf(loop: Loop): PanelLoop {
	const schedule = loop.schedule
	return {
		loopId: loop.id.value,
		title: panelLoopTitle(loop.prompt),
		schedule: panelLoopScheduleOf(schedule),
		enabled: loop.enabled,
		nextRunAt: loop.nextRunAt?.toISOString(),
		lastFiredAt: loop.lastFiredAt?.toISOString(),
	}
}
