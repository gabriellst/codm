import { describe, expect, it } from 'bun:test'
import { AskAnswerKind, AskEffect, StopKind } from '@codm/contracts-typescript/wire/enums'
import { ASK_OPTION_IDS, askDueAt, QUESTION_DEADLINE_DEFAULT_MINUTES, StopAsk, type StopAskProps } from './StopAsk'

const yesNo = [
	{ id: 'yes', label: 'Sim' },
	{ id: 'no', label: 'Não' },
]

const question = (overrides: Partial<StopAskProps> = {}): StopAskProps => ({
	requested: StopKind.QUESTION_ASKED,
	question: 'Uso o tema claro?',
	options: yesNo,
	default: { kind: AskAnswerKind.OPTION, optionId: 'yes' },
	effects: [],
	...overrides,
})

describe('StopAsk — the escalation rule has ONE owner', () => {
	it('a question with no effect stays a question', () => {
		expect(new StopAsk(question()).kind).toBe(StopKind.QUESTION_ASKED)
	})

	it('any declared effect escalates a question to a decision', () => {
		for (const effect of Object.values(AskEffect)) {
			expect(new StopAsk(question({ effects: [effect] })).kind).toBe(StopKind.DECISION_REQUESTED)
		}
	})

	it('a decision stays a decision with or without effects', () => {
		expect(new StopAsk(question({ requested: StopKind.DECISION_REQUESTED, default: undefined })).kind).toBe(StopKind.DECISION_REQUESTED)
	})

	it('toAsk is the wire shape — what the stop stores, without the requested kind', () => {
		const ask = new StopAsk(question({ addresseeId: 'participant-a' })).toAsk()
		expect(ask).toEqual({
			question: 'Uso o tema claro?',
			options: yesNo,
			default: { kind: AskAnswerKind.OPTION, optionId: 'yes' },
			effects: [],
			addresseeId: 'participant-a',
		})
		expect('requested' in ask).toBe(false)
	})
})

describe('StopAsk — the invariants the wire schema leaves out', () => {
	it('FALSEADOR — a question without a default does not exist', () => {
		expect(() => new StopAsk(question({ default: undefined }))).toThrow(expect.objectContaining({ name: 'ASK_DEFAULT_REQUIRED' }))
	})

	it('a question that escalates needs no default — a decision waits for a person', () => {
		expect(new StopAsk(question({ default: undefined, effects: [AskEffect.PUBLISH] })).kind).toBe(StopKind.DECISION_REQUESTED)
	})

	it('FALSEADOR — the same option id twice is refused', () => {
		expect(() => new StopAsk(question({ options: [...yesNo, { id: 'yes', label: 'Talvez' }] }))).toThrow(
			expect.objectContaining({ name: 'ASK_OPTIONS_DUPLICATED' }),
		)
	})

	it('FALSEADOR — an OPTION default must name an option of this ask', () => {
		expect(() => new StopAsk(question({ default: { kind: AskAnswerKind.OPTION, optionId: 'maybe' } }))).toThrow(
			expect.objectContaining({ name: 'ASK_OPTION_UNKNOWN' }),
		)
	})

	it('a TEXT default needs no options — a free-text question', () => {
		expect(new StopAsk(question({ options: [], default: { kind: AskAnswerKind.TEXT, text: 'sigo com o rascunho' } })).kind).toBe(
			StopKind.QUESTION_ASKED,
		)
	})
})

describe('askDueAt — the clock of a question (0.13.6: 2 h by default, the agent may ask for another)', () => {
	it('is the delivery instant plus 2 h when the agent asked for no deadline', () => {
		const delivered = new Date('2026-11-30T12:00:00.000Z')
		expect(QUESTION_DEADLINE_DEFAULT_MINUTES).toBe(120)
		expect(askDueAt(delivered).toISOString()).toBe('2026-11-30T14:00:00.000Z')
	})

	it('is the delivery instant plus the minutes the agent asked for', () => {
		expect(askDueAt(new Date('2026-11-30T12:00:00.000Z'), 15).toISOString()).toBe('2026-11-30T12:15:00.000Z')
	})
})

describe('StopAsk.withOptions — what AskOperator declares (0.13.6)', () => {
	it('mints the option ids A, B, … in the order the labels were listed', () => {
		const ask = StopAsk.withOptions({ question: 'Qual cor?', labels: ['Azul', 'Verde', 'Roxo'] })
		expect(ask.options).toEqual([
			{ id: 'A', label: 'Azul' },
			{ id: 'B', label: 'Verde' },
			{ id: 'C', label: 'Roxo' },
		])
		expect(ASK_OPTION_IDS).toHaveLength(6)
	})

	it('with a recommended option it is a QUESTION — the recommended one is its default', () => {
		const ask = StopAsk.withOptions({ question: 'Qual cor?', labels: ['Azul', 'Verde'], recommended: 'B' })
		expect(ask.kind).toBe(StopKind.QUESTION_ASKED)
		expect(ask.default).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'B' })
		expect(ask.defaultLabel()).toBe('Verde')
		expect(ask.toAsk().effects).toEqual([])
	})

	it('without one it is a DECISION — no default, the task waits for a person', () => {
		const ask = StopAsk.withOptions({ question: 'Qual cor?', labels: ['Azul', 'Verde'] })
		expect(ask.kind).toBe(StopKind.DECISION_REQUESTED)
		expect(ask.default).toBeUndefined()
	})

	it('FALSEADOR — a recommendation that names no option is ASK_OPTION_UNKNOWN', () => {
		expect(() => StopAsk.withOptions({ question: 'Qual cor?', labels: ['Azul', 'Verde'], recommended: 'C' })).toThrow(
			expect.objectContaining({ name: 'ASK_OPTION_UNKNOWN' }),
		)
	})

	it('FALSEADOR — a recommendation with no options at all is ASK_OPTION_UNKNOWN', () => {
		expect(() => StopAsk.withOptions({ question: 'Qual cor?', labels: [], recommended: 'A' })).toThrow(
			expect.objectContaining({ name: 'ASK_OPTION_UNKNOWN' }),
		)
	})
})
