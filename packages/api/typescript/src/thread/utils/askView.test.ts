import { describe, expect, it } from 'bun:test'
import { AskAnswerKind, StopKind } from '@codm/contracts-typescript/wire/enums'
import type { StopAsk } from '@shared/objects'
import { AskViewSchema } from '@shared/schemas'
import { askViewOf } from './askView'

const options = [
	{ id: 'now', label: 'Publicar agora' },
	{ id: 'later', label: 'Esperar o fim do dia' },
]
const question = (fallback: StopAsk['default']): StopAsk => ({ question: 'Publico agora?', options, default: fallback, effects: [] })

/**
 * The ask as the panel sees it (perguntas com recomendada, 30/11): its number within the issue (`seq` — what
 * people quote as `1A`) and, on a question, which option carries the ⭐. Both are optional on the wire, so a
 * view without them is still a valid one.
 */
describe('askViewOf — number and the recommended option', () => {
	it('a question whose default is an option names that option, and carries its number', () => {
		const view = askViewOf(
			{ kind: StopKind.QUESTION_ASKED, ask: question({ kind: AskAnswerKind.OPTION, optionId: 'now' }), seq: 2, dueAt: undefined },
			'APP-12',
		)
		expect(view).toEqual({
			kind: StopKind.QUESTION_ASKED,
			code: 'APP-12 · D2',
			number: 2,
			question: 'Publico agora?',
			reply: { kind: AskAnswerKind.OPTION, options },
			defaultLabel: 'Publicar agora',
			defaultOptionId: 'now',
			dueAt: undefined,
		})
		expect(AskViewSchema.safeParse(view).success).toBe(true)
	})

	it('a question whose default is free text has no ⭐ option — the label still says what it goes on with', () => {
		const view = askViewOf(
			{ kind: StopKind.QUESTION_ASKED, ask: question({ kind: AskAnswerKind.TEXT, text: 'Amanhã cedo' }), seq: 1, dueAt: undefined },
			'APP-12',
		)
		expect(view?.kind === StopKind.QUESTION_ASKED && view.defaultOptionId).toBeUndefined()
		expect(view?.kind === StopKind.QUESTION_ASKED && view.defaultLabel).toBe('Amanhã cedo')
	})

	it('a decision carries its number; a stop without a seq carries none (never a guessed one)', () => {
		const decision = { question: 'Publico?', options, effects: [] } satisfies StopAsk
		expect(askViewOf({ kind: StopKind.DECISION_REQUESTED, ask: decision, seq: 3, dueAt: undefined }, 'APP-12')?.number).toBe(3)
		const legacy = askViewOf({ kind: StopKind.DECISION_REQUESTED, ask: decision, seq: undefined, dueAt: undefined }, 'APP-12')
		expect(legacy?.number).toBeUndefined()
		expect(AskViewSchema.safeParse(legacy).success).toBe(true)
	})
})
