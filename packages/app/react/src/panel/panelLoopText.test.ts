import { describe, expect, it } from 'bun:test'
import type { DayOfWeek } from '@codm/client-typescript/typescript-cloud'
import i18n from '@/lib/i18n'
import { loopCadence, loopWhen, sortLoops, type PanelLoop } from './panelLoopText'

/**
 * N9 — the words of a loop card, pinned with a fixed catalog (pt and en), locale and clock. The expected strings
 * are the RENDERED wording (interpolated and formatted), which is what this module exists to get right.
 */

const pt = i18n.getFixedT('pt')
const en = i18n.getFixedT('en')

const EVERY_DAY: DayOfWeek[] = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']

/** Friday, 4 Dec 2026, 10:00 local — "now" for every relative day below. */
const NOW = new Date(2026, 11, 4, 10, 0)
const local = (month: number, day: number, h: number, m: number) => new Date(2026, month, day, h, m).toISOString()
/**
 * An en-US clock time built by the same `Intl` call the module makes — the space before AM/PM differs across ICU
 * versions (a plain or a narrow no-break space), so a literal would pass on one runner and fail on the next.
 */
const enTime = (h: number, m: number) =>
	new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit' }).format(new Date(2026, 0, 1, h, m))

const daily = (timeOfDay: string, weekdays: DayOfWeek[]): PanelLoop['schedule'] => ({
	kind: 'DAILY',
	timeOfDay,
	weekdays,
	timezone: 'America/Sao_Paulo',
})
const every = (everyMinutes: number): PanelLoop['schedule'] => ({ kind: 'INTERVAL', everyMinutes })

describe('loopCadence', () => {
	it('DAILY on all seven days is "every day", whatever order (or repeats) the days come in', () => {
		expect(loopCadence(daily('13:00', [...EVERY_DAY].reverse()), pt, 'pt-BR')).toBe('Todo dia às 13:00')
		expect(loopCadence(daily('13:00', EVERY_DAY), en, 'en-US')).toBe(`Every day at ${enTime(13, 0)}`)
		expect(loopCadence(daily('13:00', [...EVERY_DAY, 'MONDAY']), pt, 'pt-BR')).toBe('Todo dia às 13:00')
	})

	it('DAILY on some days lists them short, in week order, capitalized', () => {
		expect(loopCadence(daily('09:00', ['WEDNESDAY', 'MONDAY']), pt, 'pt-BR')).toBe('Seg, qua às 09:00')
		expect(loopCadence(daily('09:00', ['WEDNESDAY', 'MONDAY']), en, 'en-US')).toBe(`Mon, Wed at ${enTime(9, 0)}`)
		expect(loopCadence(daily('09:00', ['SUNDAY']), pt, 'pt-BR')).toBe('Dom às 09:00')
	})

	it('INTERVAL reads in minutes, whole hours, or hours and minutes', () => {
		expect(loopCadence(every(30), pt, 'pt-BR')).toBe('A cada 30 min')
		expect(loopCadence(every(120), pt, 'pt-BR')).toBe('A cada 2 h')
		expect(loopCadence(every(90), pt, 'pt-BR')).toBe('A cada 1 h 30 min')
		expect(loopCadence(every(90), en, 'en-US')).toBe('Every 1 h 30 min')
		expect(loopCadence(every(10080), pt, 'pt-BR')).toBe('A cada 168 h')
	})
})

describe('loopWhen', () => {
	it('says today / tomorrow / yesterday by calendar day, in the viewer`s time format', () => {
		expect(loopWhen(local(11, 4, 13, 0), pt, 'pt-BR', NOW)).toBe('hoje 13:00')
		expect(loopWhen(local(11, 4, 0, 5), pt, 'pt-BR', NOW)).toBe('hoje 00:05')
		expect(loopWhen(local(11, 5, 9, 0), pt, 'pt-BR', NOW)).toBe('amanhã 09:00')
		expect(loopWhen(local(11, 3, 23, 50), pt, 'pt-BR', NOW)).toBe('ontem 23:50')
		expect(loopWhen(local(11, 4, 13, 0), en, 'en-US', NOW)).toBe(`today ${enTime(13, 0)}`)
	})

	it('further away: the short weekday and the date', () => {
		expect(loopWhen(local(10, 30, 9, 0), pt, 'pt-BR', NOW)).toBe('seg 30/11 09:00')
		expect(loopWhen(local(11, 7, 9, 0), pt, 'pt-BR', NOW)).toBe('seg 07/12 09:00')
		expect(loopWhen(local(10, 30, 9, 0), en, 'en-US', NOW)).toBe(`Mon 11/30 ${enTime(9, 0)}`)
	})

	it('an instant it cannot read comes back as it came', () => {
		expect(loopWhen('not a date', pt, 'pt-BR', NOW)).toBe('not a date')
	})
})

describe('sortLoops', () => {
	const loop = (title: string, enabled: boolean, nextRunAt?: string): PanelLoop => ({
		loopId: `0b7f1c2e-1a2b-4c3d-8e4f-${title.padStart(12, '0')}`,
		title,
		schedule: { kind: 'INTERVAL', everyMinutes: 15 },
		enabled,
		...(nextRunAt && { nextRunAt }),
	})

	it('active first, then by next run (none last), then by title', () => {
		const sorted = sortLoops([
			loop('pausedSoon', false, local(11, 4, 10, 5)),
			loop('activeNone', true),
			loop('activeLate', true, local(11, 5, 9, 0)),
			loop('activeSoon', true, local(11, 4, 10, 15)),
			loop('pausedNone', false),
			loop('activeLateB', true, local(11, 5, 9, 0)),
		])
		expect(sorted.map(item => item.title)).toEqual(['activeSoon', 'activeLate', 'activeLateB', 'activeNone', 'pausedSoon', 'pausedNone'])
	})
})
