import type { Transaction } from '@codm/core-typescript'
import { injectable } from 'tsyringe-neo'
import { OpenIssuesReader, type SteerableIssueRef } from '../OpenIssuesReader'

/**
 * The words of a message that COULD be a task key: every key has a dash by construction (`issueKeyOf` ends it in
 * `-<n>`; the older `APP-12` and the long slugs too). Which of them IS a key is decided by looking it up among the
 * conversation's tasks, never by its shape — `video-na-landing-19` and `BDA-15` take the same path.
 */
const DASHED_WORD = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+/gu
/** The most dashed words one message is checked for (a pasted URL is full of them). */
const KEY_CANDIDATES_MAX = 8

export type RuleRouteVia = 'REPLY_QUOTE' | 'KEY_IN_TEXT'

/**
 * THE RULE LAYER OF THE ROUTER (fase 2, item 1 — `.specs/2026-11-16-falar-e-parar-na-hora-design.md`).
 *
 * Decides, WITHOUT a model and in milliseconds, whether an incoming message belongs to one running
 * issue, so it can go straight to that issue's session instead of waiting in the orchestrator's queue:
 *
 *  1. It QUOTES a message linked to an issue (fase 0 records that link) → that issue. Measured on a real
 *     install: more than half of what people write in a group quotes the agent.
 *  2. It NAMES exactly one issue by its short key → that issue.
 *
 * Only a WORKING issue is routed: a completed or waiting one needs reopening or a stop resolution, which
 * is the orchestrator's decision. Anything ambiguous (two keys, no match) returns nothing and the message
 * takes the usual path — the rule layer never guesses.
 */
@injectable()
export class RuleRouter {
	constructor(private readonly issues: OpenIssuesReader) {}

	async route(
		input: { threadId: string; quotedIssueId?: string; text: string },
		tx?: Transaction,
	): Promise<{ issue: SteerableIssueRef; via: RuleRouteVia } | undefined> {
		const found = await this.resolve(input, tx)
		return found && !found.issue.needsReopen ? found : undefined
	}

	/**
	 * The TARGET of a control word (fase 2, item 2 — "pare APP-12", "continue" quoting an issue): the same
	 * two rules as `route`, but ANY non-archived issue of the thread, not only a WORKING one. A NEEDS_INPUT
	 * issue can be paused, and a paused one resumed — the lifecycle is the entity's to judge, not the
	 * router's. Ambiguity still returns nothing: a command never guesses its target.
	 */
	async target(
		input: { threadId: string; quotedIssueId?: string; text: string },
		tx?: Transaction,
	): Promise<{ issue: SteerableIssueRef; via: RuleRouteVia } | undefined> {
		return this.resolve(input, tx)
	}

	private async resolve(
		input: { threadId: string; quotedIssueId?: string; text: string },
		tx?: Transaction,
	): Promise<{ issue: SteerableIssueRef; via: RuleRouteVia } | undefined> {
		if (input.quotedIssueId) {
			const issue = await this.issues.steerableIssue(input.threadId, input.quotedIssueId, tx)
			return issue ? { issue, via: 'REPLY_QUOTE' } : undefined
		}
		const candidates = [...new Set([...input.text.matchAll(DASHED_WORD)].map(match => match[0].toLowerCase()))].slice(0, KEY_CANDIDATES_MAX)
		const named = new Map<string, SteerableIssueRef>()
		for (const candidate of candidates) {
			const issue = await this.issues.steerableIssueByKey(input.threadId, candidate, tx)
			if (issue) named.set(issue.issueId, issue)
		}
		// Exactly ONE task named — two is ambiguous, and the orchestrator decides.
		const [issue, ...others] = [...named.values()]
		return issue && others.length === 0 ? { issue, via: 'KEY_IN_TEXT' } : undefined
	}
}
