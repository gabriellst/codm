import { AskAnswerKind } from '@codm/contracts-typescript/wire/enums'
import { ASK_TEXT_MAX, type AskAnswer, type StopAsk } from '@shared/objects'
import type { Stop } from '../entities/Thread'
import { ASKED_AS } from '../objects/StopAsk'

// READING AN ANSWER OUT OF A GROUP MESSAGE (0.13.6 slice A2, rule 5 of `.specs/2026-11-30-perguntas-com-recomendada-design.md`).
// No model, the same style as `controlCommand.ts`. Written for THIS line, not ported from main: here the number
// in `1A` is the ask's number within its task (`seq`), never an option's position.
//
//  - QUOTING the message that asked: `A`, `b`, `A)`, `opção A`, the option's label, `1A` / `1: texto` (the number
//    names an open ask of the same task), or any other text — which is the "Outro" answer.
//  - NOT quoting: ONLY the two strict shapes `1A` and `1: texto`, and only when ONE task of the conversation has
//    open asks. Anything else is ordinary conversation and is left alone.

/** `1A` — an ask's number and an option letter, the whole message. */
const NUMBERED_OPTION = /^\s*(\d+)\s*([A-Fa-f])\s*$/
/**
 * `1: texto` — an ask's number, a colon, a SPACE and free text that does not start with a digit. Strict on
 * purpose: without the space and the no-digit rule, ordinary messages read as answers — "1:30 chego",
 * "1.5 horas", "2-3 dias" (the group format tells people to write `1: texto`).
 */
const NUMBERED_TEXT = /^\s*(\d+)\s*:\s+(?!\d)(\S.*)$/
/** A bare option, as a quoted reply may carry it: `A`, `b`, `A)`, `A.`, `opção A`, `opcao a`. */
const BARE_OPTION = /^(?:op[çc][ãa]o\s+)?([A-Fa-f])\s*[).]?$/iu
/** The mentions people put in front of a reply (`@bk A`) — stripped before reading it. */
const LEADING_MENTIONS = /^(?:\s*@\S+)*\s*/u

/** A reading: which open ask the message answers, and with what. */
export interface AskReply {
	stop: Stop & { ask: StopAsk }
	answer: AskAnswer
}

/** The open asks of TASKS among a conversation's open stops — the stops a person can answer in the group. */
export function openAsksOf(stops: readonly Stop[]): (Stop & { ask: StopAsk })[] {
	return stops.filter(
		(stop): stop is Stop & { ask: StopAsk } =>
			ASKED_AS[stop.kind] !== undefined && stop.ask !== undefined && stop.issueId !== undefined && !stop.resolvedAt,
	)
}

/** Case- and accent-insensitive form of a label, for "typed the option's own words". */
function fold(text: string): string {
	return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase()
}

/** The option a letter names — `undefined` when this ask does not offer it (never a guess). */
function offered(ask: StopAsk, letter: string): AskAnswer | undefined {
	const id = letter.toUpperCase()
	return ask.options.some(option => option.id === id) ? { kind: AskAnswerKind.OPTION, optionId: id } : undefined
}

/**
 * What `text` answers to `ask` — a bare option it offers, an option's own label, or free text ("Outro", always
 * admissible). `undefined` for nothing readable (empty) or a bare letter the ask does not offer: "F" to an ask
 * with A and B is not somebody's answer, it is a typo, and it must not be recorded as one.
 */
export function answerTo(ask: StopAsk, text: string): AskAnswer | undefined {
	const answer = text.replace(LEADING_MENTIONS, '').trim()
	if (answer.length === 0) return undefined
	const bare = BARE_OPTION.exec(answer)
	if (bare?.[1]) return offered(ask, bare[1])
	const byLabel = ask.options.find(option => fold(option.label) === fold(answer))
	if (byLabel) return { kind: AskAnswerKind.OPTION, optionId: byLabel.id }
	return { kind: AskAnswerKind.TEXT, text: answer.slice(0, ASK_TEXT_MAX) }
}

/** `1A` / `1: texto` — the ask's number and what follows it; `undefined` for any other shape. */
function numbered(text: string): { seq: number; letter?: string; rest?: string } | undefined {
	const option = NUMBERED_OPTION.exec(text)
	if (option?.[1] && option[2]) return { seq: Number(option[1]), letter: option[2] }
	const free = NUMBERED_TEXT.exec(text)
	if (free?.[1] && free[2]) return { seq: Number(free[1]), rest: free[2] }
	return undefined
}

/** The answer a numbered reply gives to `ask` — its letter (when offered) or its text. */
function numberedAnswer(ask: StopAsk, reading: { letter?: string; rest?: string }): AskAnswer | undefined {
	if (reading.letter) return offered(ask, reading.letter)
	return reading.rest === undefined ? undefined : answerTo(ask, reading.rest)
}

/**
 * A reply QUOTING the message that put `quoted` to the group. A number names an open ask of the SAME task
 * (`2A` quoting question 1 answers question 2 of that task); a number that names none is read as free text for
 * the quoted ask — "2: pessoas" is an answer to the question quoted, not a typo.
 */
export function readQuotedReply(text: string, quoted: Stop & { ask: StopAsk }, open: readonly Stop[]): AskReply | undefined {
	const body = text.replace(LEADING_MENTIONS, '')
	const reading = numbered(body)
	if (reading) {
		const target = openAsksOf(open).find(stop => stop.issueId === quoted.issueId && stop.seq === reading.seq)
		if (target) {
			const answer = numberedAnswer(target.ask, reading)
			return answer ? { stop: target, answer } : undefined
		}
	}
	const answer = answerTo(quoted.ask, body)
	return answer ? { stop: quoted, answer } : undefined
}

/**
 * A reply that quotes nothing: an answer ONLY in the strict shapes `1A` / `1: texto`, and only when exactly ONE
 * task of the conversation has open asks — then the number is that task's ask. Two tasks with open asks, a
 * number that names no open ask, a letter not offered, any other shape ⇒ `undefined`: ordinary conversation.
 */
export function readUnquotedReply(text: string, open: readonly Stop[]): AskReply | undefined {
	const reading = numbered(text)
	if (!reading) return undefined
	const asks = openAsksOf(open)
	const tasks = new Set(asks.map(stop => stop.issueId))
	if (tasks.size !== 1) return undefined
	const target = asks.find(stop => stop.seq === reading.seq)
	if (!target) return undefined
	const answer = numberedAnswer(target.ask, reading)
	return answer ? { stop: target, answer } : undefined
}
