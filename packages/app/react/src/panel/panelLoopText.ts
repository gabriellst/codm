import {
	DayOfWeekEnum,
	LoopScheduleKindEnum,
	type DayOfWeek,
	type GetPanelBoardQueryResponse,
} from '@codm/client-typescript/typescript-cloud'
import type { Locale } from '@/lib/locale'

/**
 * The words of the loops strip (N9 — `.specs/2026-12-04-loops-no-painel-design.md`), as pure functions of the
 * loop, the locale and `now`: the cadence ("Todo dia às 13:00", "Seg, qua às 09:00", "A cada 1 h 30 min"), when
 * it runs next or ran last ("hoje 13:00", "amanhã 09:00", "seg 01/12 09:00") and the order of the cards. No
 * clock and no i18n instance of their own — `t`, `locale` and `now` are handed in, so a test pins all three.
 */

export type PanelLoop = GetPanelBoardQueryResponse['loops'][number]
type Schedule = PanelLoop['schedule']

/** The catalog lookup — the page's `t`, or a fixed one in a test. */
export type Translate = (key: string, options?: Record<string, unknown>) => string

/** Week order, Monday first — the order the desktop's picker renders and the order the strip lists the days in. */
const WEEK: readonly DayOfWeek[] = [
	DayOfWeekEnum.MONDAY,
	DayOfWeekEnum.TUESDAY,
	DayOfWeekEnum.WEDNESDAY,
	DayOfWeekEnum.THURSDAY,
	DayOfWeekEnum.FRIDAY,
	DayOfWeekEnum.SATURDAY,
	DayOfWeekEnum.SUNDAY,
]
/** `Date#getDay()` (0 = Sunday) → the wire's day. */
const BY_GET_DAY: readonly DayOfWeek[] = [
	DayOfWeekEnum.SUNDAY,
	DayOfWeekEnum.MONDAY,
	DayOfWeekEnum.TUESDAY,
	DayOfWeekEnum.WEDNESDAY,
	DayOfWeekEnum.THURSDAY,
	DayOfWeekEnum.FRIDAY,
	DayOfWeekEnum.SATURDAY,
]

const upperFirst = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1)

const timeFormat = (locale: Locale) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })

/**
 * A wall-clock `HH:MM` in the viewer's locale ("13:00" / "01:00 PM"). It is the loop's own clock (read in the
 * loop's timezone), so it is formatted, never converted.
 */
function wallClock(timeOfDay: string, locale: Locale): string {
	const [hours, minutes] = timeOfDay.split(':').map(Number)
	if (hours === undefined || minutes === undefined || Number.isNaN(hours) || Number.isNaN(minutes)) return timeOfDay
	return timeFormat(locale).format(new Date(2000, 0, 1, hours, minutes))
}

/** "A cada 30 min" / "A cada 2 h" / "A cada 1 h 30 min". */
function intervalCadence(everyMinutes: number, t: Translate): string {
	const hours = Math.floor(everyMinutes / 60)
	const minutes = everyMinutes % 60
	if (hours === 0) return t('panel.loops.everyMinutes', { minutes })
	if (minutes === 0) return t('panel.loops.everyHours', { hours })
	return t('panel.loops.everyHoursMinutes', { hours, minutes })
}

/** "Todo dia às 13:00" when every day of the week is on; otherwise the days, short, in week order: "Seg, qua às 09:00". */
function dailyCadence(schedule: Extract<Schedule, { kind: 'DAILY' }>, t: Translate, locale: Locale): string {
	const on = new Set(schedule.weekdays)
	const time = wallClock(schedule.timeOfDay, locale)
	if (WEEK.every(day => on.has(day))) return t('panel.loops.everyDay', { time })
	const days = WEEK.filter(day => on.has(day))
		.map(day => t(`panel.loops.weekday.${day}`))
		.join(', ')
	return upperFirst(t('panel.loops.onDays', { days, time }))
}

/** The loop's cadence — one wording per schedule shape. */
export function loopCadence(schedule: Schedule, t: Translate, locale: Locale): string {
	switch (schedule.kind) {
		case LoopScheduleKindEnum.DAILY:
			return dailyCadence(schedule, t, locale)
		case LoopScheduleKindEnum.INTERVAL:
			return intervalCadence(schedule.everyMinutes, t)
		default: {
			const unknownShape: never = schedule
			return unknownShape
		}
	}
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

/**
 * An instant in the viewer's time and locale, with the day said the way people say it: "hoje 13:00", "amanhã
 * 09:00", "ontem 13:00" — and further away the short weekday and the date, "seg 01/12 09:00". The day difference
 * is by CALENDAR day (rounded, so a DST night does not shift it). An unparseable instant comes back as it came.
 */
export function loopWhen(iso: string, t: Translate, locale: Locale, now: Date): string {
	const date = new Date(iso)
	if (Number.isNaN(date.getTime())) return iso
	const time = timeFormat(locale).format(date)
	const days = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000)
	if (days === 0) return t('panel.loops.today', { time })
	if (days === 1) return t('panel.loops.tomorrow', { time })
	if (days === -1) return t('panel.loops.yesterday', { time })
	return t('panel.loops.onDate', {
		weekday: t(`panel.loops.weekday.${BY_GET_DAY[date.getDay()]}`),
		date: new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' }).format(date),
		time,
	})
}

/** The strip's order: active loops first, then by next run (soonest first; a loop with none goes last), then title. */
export function sortLoops(loops: readonly PanelLoop[]): PanelLoop[] {
	const next = (loop: PanelLoop) => (loop.nextRunAt ? new Date(loop.nextRunAt).getTime() : Number.POSITIVE_INFINITY)
	return [...loops].sort((a, b) => Number(b.enabled) - Number(a.enabled) || next(a) - next(b) || a.title.localeCompare(b.title))
}
