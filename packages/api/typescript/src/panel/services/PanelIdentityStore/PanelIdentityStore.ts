import type { Transaction } from '@codm/core-typescript'
import type { PanelMember } from '@codm/contracts/db/pg'
// The open stops as the shared schema types them (with the parsed `ask`), not as the jsonb column's loose
// row type: every store parses the column on read (`PanelOpenStopSchema`), so the panel works on validated data.
import type { PanelOpenStop, PanelLoopSchema } from '@shared/schemas'
import type Z from 'zod'

/** One loop of a group as the panel shows it (N9) — the shared `PanelLoopSchema`, which the board parses on read. */
export type PanelLoop = Z.output<typeof PanelLoopSchema>

export type { PanelMember, PanelOpenStop }

/** The group a link opens, with the people — and the open stops — the daemon last reported in it. */
export interface PanelIdentityGroup {
	threadId: string
	ownerId: string
	members: PanelMember[]
	openStops: PanelOpenStop[]
}

/** One of an owner's groups as the person switcher lists it (painel por pessoa): its link, its name, its people. */
export interface PanelOwnerGroup {
	threadId: string
	ownerId: string
	name: string
	token: string
	members: PanelMember[]
}

export interface PanelCodeRequestRow {
	id: string
	ownerId: string
	threadId: string
	memberId: string
	requestedAt: Date
	codeHash: string | null
	issuedAt: Date | null
	expiresAt: Date | null
	attempts: number
	usedAt: Date | null
}

export interface PanelSessionRow {
	tokenHash: string
	ownerId: string
	threadId: string
	memberId: string
	/** The member's opaque person id (painel por pessoa) — null/absent: the session counts on its own group only. */
	personId?: string | null
	createdAt: Date
	expiresAt: Date
}

/**
 * Who a panel visitor is (fase 2, item 6a) — the roster the daemon reports, the code requests a person
 * makes, and the device sessions a verified code opens.
 *
 * The writes that guard a SECRET are one conditional statement each, never a read-then-write in a use
 * case: issuing (`issue`), spending an attempt (`spendAttempt`) and consuming a code (`consume`) are each
 * a single `UPDATE … WHERE … RETURNING`, so two tabs with the same code cannot both win and a burst of
 * guesses cannot exceed the cap. The request rate limit is read-then-insert on purpose: a race there
 * costs one extra DM, not a guess.
 */
export abstract class PanelIdentityStore {
	/** The group a link token opens, or nothing. */
	abstract groupByToken(token: string, tx?: Transaction): Promise<PanelIdentityGroup | undefined>
	/**
	 * Every group of one owner, with its link and roster (painel por pessoa) — read by the owner index; the
	 * caller filters the rosters in memory (the `members` jsonb is never queried inside).
	 */
	abstract groupsOfOwner(ownerId: string, tx?: Transaction): Promise<PanelOwnerGroup[]>
	/**
	 * Replace a group's roster and open stops — and its loops when the roster carries them (N9: `loops` absent =
	 * a daemon that does not report them, the stored ones are KEPT; present, even empty, = replaced) — in ONE
	 * statement, only when the group is the caller's. Returns whether it was.
	 */
	abstract replaceRoster(
		ownerId: string,
		threadId: string,
		roster: { members: readonly PanelMember[]; openStops: readonly PanelOpenStop[]; loops?: readonly PanelLoop[] },
		tx?: Transaction,
	): Promise<boolean>

	/** Request times since `since` — one member's, or the whole group's when `memberId` is omitted. */
	abstract requestTimes(threadId: string, memberId: string | undefined, since: Date, tx?: Transaction): Promise<Date[]>
	abstract insertRequest(row: PanelCodeRequestRow, tx?: Transaction): Promise<void>
	/** Requests of this owner made since `since` and not handed to the daemon yet, oldest first. */
	abstract pendingRequests(ownerId: string, since: Date, tx?: Transaction): Promise<PanelCodeRequestRow[]>
	/** Stamp a request as handed over with its code HMAC — true for exactly one caller. Only the LATEST issued code of a member is ever checked, so a new one retires the older ones. */
	abstract issue(request: PanelCodeRequestRow, codeHash: string, issuedAt: Date, expiresAt: Date, tx?: Transaction): Promise<boolean>
	/** The member's most recently issued code, if any. */
	abstract latestIssued(threadId: string, memberId: string, tx?: Transaction): Promise<PanelCodeRequestRow | undefined>
	/** Spend one try (attempts + 1) unless the cap is reached. Returns the new count, or nothing when capped. */
	abstract spendAttempt(requestId: string, max: number, tx?: Transaction): Promise<number | undefined>
	/** Mark the code used — true for exactly one caller. */
	abstract consume(requestId: string, at: Date, tx?: Transaction): Promise<boolean>

	abstract insertSession(row: PanelSessionRow, tx?: Transaction): Promise<void>
	abstract findSession(tokenHash: string, tx?: Transaction): Promise<PanelSessionRow | undefined>
	abstract deleteSession(tokenHash: string, tx?: Transaction): Promise<void>
	/**
	 * Promote a per-group session to a PERSON session (painel por pessoa): stamp `personId` on it — only
	 * while it has none, so a promotion never re-points a session. Returns whether it was stamped.
	 */
	abstract attachPerson(tokenHash: string, personId: string, tx?: Transaction): Promise<boolean>

	/** The link was rotated: every session OPENED on the group (person sessions included) and every code request of it dies. */
	abstract revokeGroup(threadId: string, tx?: Transaction): Promise<void>
	/** Drop this owner's code requests older than `requestsBefore` and its sessions expired by `now`. */
	abstract purge(ownerId: string, requestsBefore: Date, now: Date, tx?: Transaction): Promise<void>
}
