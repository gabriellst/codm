import { describe, expect, it } from 'bun:test'
import { AskAnswerKind, StopKind } from '@codm/contracts-typescript/wire/enums'
import type { Stop } from '../entities/Thread'
import { StopAsk } from '../objects/StopAsk'
import { answerTo, readQuotedReply, readUnquotedReply } from './askReply'

const THREAD = '019e4d24-6524-7041-9e1c-000000000001'
const ISSUE_1 = '019e4d24-6524-7041-9e1c-0000000000a1'
const ISSUE_2 = '019e4d24-6524-7041-9e1c-0000000000a2'

let n = 0
function ask(
	issueId: string,
	seq: number,
	labels = ['Publicar agora', 'Esperar o fim do dia'],
): Stop & { ask: ReturnType<StopAsk['toAsk']> } {
	n += 1
	const value = StopAsk.withOptions({ question: `Pergunta ${seq}?`, labels, recommended: 'A' })
	return {
		stopId: `019e4d24-6524-7041-9e1c-${String(n).padStart(12, '0')}`,
		ownerId: '019e4d24-6524-7041-9e1c-0000000000ff',
		threadId: THREAD,
		issueId,
		kind: StopKind.QUESTION_ASKED,
		title: 't',
		detail: '',
		raisedAt: new Date(),
		ask: value.toAsk(),
		seq,
		askEntryId: `entry-${n}`,
	}
}

describe('reading an answer out of a group message (0.13.6 slice A2)', () => {
	describe('quoting the question', () => {
		const one = ask(ISSUE_1, 1)
		const two = ask(ISSUE_1, 2, ['Mandar', 'Segurar', 'Perguntar'])

		it.each([
			['A', 'A'],
			['b', 'B'],
			['A)', 'A'],
			['  a. ', 'A'],
			['opção B', 'B'],
			['Opcao a', 'A'],
			['@bk A', 'A'],
			['publicar AGORA', 'A'],
		])('%p is option %p of the quoted question', (text, optionId) => {
			expect(readQuotedReply(text, one, [one, two])).toEqual({ stop: one, answer: { kind: AskAnswerKind.OPTION, optionId } })
		})

		it('a number names another open question of the SAME task — "2C" quoting question 1 answers question 2', () => {
			expect(readQuotedReply('2C', one, [one, two])).toEqual({ stop: two, answer: { kind: AskAnswerKind.OPTION, optionId: 'C' } })
			expect(readQuotedReply('2: só amanhã', one, [one, two])).toEqual({
				stop: two,
				answer: { kind: AskAnswerKind.TEXT, text: 'só amanhã' },
			})
		})

		it('a number that names no open question is free text for the quoted one — "3: pessoas" is an answer, not a typo', () => {
			expect(readQuotedReply('3: pessoas', one, [one, two])).toEqual({
				stop: one,
				answer: { kind: AskAnswerKind.TEXT, text: '3: pessoas' },
			})
		})

		it('anything else is "Outro" — free text', () => {
			expect(readQuotedReply('publica amanhã às 9h', one, [one])).toEqual({
				stop: one,
				answer: { kind: AskAnswerKind.TEXT, text: 'publica amanhã às 9h' },
			})
		})

		it('FALSEADOR — a letter the question does not offer is not an answer (never recorded as text "F")', () => {
			expect(readQuotedReply('F', one, [one])).toBeUndefined()
			expect(readQuotedReply('2F', one, [one, two])).toBeUndefined()
		})

		it('nothing left after the mention is not an answer', () => {
			expect(answerTo(one.ask, '@bk   ')).toBeUndefined()
		})
	})

	describe('not quoting', () => {
		const one = ask(ISSUE_1, 1)
		const other = ask(ISSUE_2, 1)

		it('"1A" / "1: texto" answer the one task with open questions', () => {
			expect(readUnquotedReply('1A', [one])).toEqual({ stop: one, answer: { kind: AskAnswerKind.OPTION, optionId: 'A' } })
			expect(readUnquotedReply(' 1 b ', [one])).toEqual({ stop: one, answer: { kind: AskAnswerKind.OPTION, optionId: 'B' } })
			expect(readUnquotedReply('1: depois do almoço', [one])).toEqual({
				stop: one,
				answer: { kind: AskAnswerKind.TEXT, text: 'depois do almoço' },
			})
		})

		it('FALSEADOR — two tasks with open questions: "1A" is ordinary conversation', () => {
			expect(readUnquotedReply('1A', [one, other])).toBeUndefined()
		})

		it('ordinary messages, a letter alone, a number with no open question — not answers', () => {
			expect(readUnquotedReply('A', [one])).toBeUndefined()
			expect(readUnquotedReply('bom dia, pessoal', [one])).toBeUndefined()
			expect(readUnquotedReply('2A', [one])).toBeUndefined()
			expect(readUnquotedReply('1F', [one])).toBeUndefined()
		})

		it('FALSEADOR — times, decimals and ranges are conversation, not "1: texto"', () => {
			for (const text of ['1:30 chego', '1: 30 min', '1.5 horas', '1. vou ver', '1 - depois', '2-3 dias', '1:depois'])
				expect(readUnquotedReply(text, [one])).toBeUndefined()
		})
	})
})
