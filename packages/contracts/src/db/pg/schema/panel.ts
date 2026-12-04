import { pgSchema, text, timestamp, boolean, jsonb, index, uniqueIndex, integer, primaryKey } from 'drizzle-orm/pg-core'
import {
	IssueLifeState,
	IssueStatus,
	PanelActionKind,
	PanelActionOutcome,
	type StopKind,
	type StopResolution,
} from '../../../../generated/typescript/src/wire/enums'
import { enumCheck } from './_enum'

/**
 * `panel_*` — the CLOUD projection behind the per-group web panel (fase 1 of the "tarefas visíveis"
 * plan, `.specs/2026-11-13-painel-na-nuvem-design.md`).
 *
 * Cloud-only on purpose: the daemon owns issues on the user's machine; what lives here is a READ
 * snapshot it pushes (`PUT /panel/sync`) so the people in a group can see the board without the desktop
 * app. Nothing in the cloud writes an issue — it only stores what the daemon last reported.
 */
export const panelSchema = pgSchema('panel')

/**
 * One person of a group as the panel knows them — opaque id, display name, the "pode liberar" grant, and
 * (painel por pessoa, `.specs/2026-11-30-painel-por-pessoa-design.md`) the opaque PERSON id: the same value
 * for that person in every group of the SAME owner, so one identification can open all of them. Absent on
 * rosters from daemons before it — those members are identified per group, as before.
 */
export interface PanelMember {
	memberId: string
	name: string
	canRelease: boolean
	personId?: string
}

/** An open stop of one issue the panel may answer, with the answers it admits there. */
export interface PanelOpenStop {
	stopId: string
	issueId: string
	kind: StopKind
	resolutions: StopResolution[]
	/**
	 * Fase 3 — the issue's ask (decision or question) as people answer it on the panel. JSON whose shape is
	 * owned by the TS core (`AskViewSchema`), parsed on read — the same rule as the `ask` column of
	 * `issue_stops`. Absent on a stop that asks nothing and on rosters from daemons before fase 3.
	 */
	ask?: unknown
}

/** One WhatsApp group (a daemon thread) that has a panel link. The token IS the access: whoever has it sees the group. */
export const panelGroups = panelSchema.table(
	'panel_groups',
	{
		threadId: text('thread_id').primaryKey(),
		ownerId: text('owner_id').notNull(),
		name: text('name').notNull(),
		/** 32 random bytes, base64url. Rotating it (`POST /panel/groups/:threadId/rotate`) kills the old link. */
		token: text('token').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
			.notNull()
			.$defaultFn(() => new Date()),
		rotatedAt: timestamp('rotated_at', { withTimezone: true, mode: 'date' }),
		/**
		 * The group's people as the daemon last reported them (fase 2, item 6a): `[{ memberId, name,
		 * canRelease, personId? }]`. A VALUE of the group — replaced whole on every roster push, read whole,
		 * never queried inside. Both ids are opaque HMACs the daemon derives (no phone or JID ever reaches the
		 * cloud): `memberId` is scoped by the group, so it differs across groups; `personId` is NOT — it links
		 * the same person across the owner's groups (painel por pessoa). `personId` never leaves to a browser.
		 */
		members: jsonb('members').$type<PanelMember[]>().notNull().default([]),
		/**
		 * The group's OPEN stops that the panel may answer, as the daemon last reported them with the roster
		 * (fase 2, item 6b): `[{ stopId, issueId, kind, resolutions }]`. Another VALUE of the group, replaced
		 * whole on every roster push. `resolutions` are the thread's own per-kind table, already reduced to
		 * what the panel offers — the cloud never re-derives which answers a stop admits.
		 */
		openStops: jsonb('open_stops').$type<PanelOpenStop[]>().notNull().default([]),
		/**
		 * The group's loops as the daemon last reported them with the roster (N9,
		 * `.specs/2026-12-04-loops-no-painel-design.md`): `[{ loopId, title, schedule, enabled, nextRunAt?,
		 * lastFiredAt? }]`. Another VALUE of the group — replaced whole when a roster carries `loops`, KEPT when
		 * it carries none (a daemon before N9). JSON whose shape the TS core owns (`PanelLoopSchema`), parsed on
		 * read: a row that no longer parses is dropped, never the board. The prompt itself never reaches the cloud.
		 */
		loops: jsonb('loops').$type<unknown[]>().notNull().default([]),
	},
	t => [uniqueIndex('panel_groups_token_unq').on(t.token), index('panel_groups_owner_idx').on(t.ownerId)],
)

/** One issue as the daemon last reported it — the card and, in `timeline`, its full timeline. */
export const panelIssues = panelSchema.table(
	'panel_issues',
	{
		issueId: text('issue_id').primaryKey(),
		ownerId: text('owner_id').notNull(),
		threadId: text('thread_id').notNull(),
		key: text('key').notNull(),
		title: text('title').notNull(),
		status: text('status').$type<IssueStatus>().notNull(),
		lifeState: text('life_state').$type<IssueLifeState>().notNull(),
		waitingForProviderUntil: timestamp('waiting_for_provider_until', { withTimezone: true, mode: 'date' }),
		/** Fase 5 — when a failed turn's next attempt is due (`WAITING_RETRY`); null otherwise. */
		retryingAt: timestamp('retrying_at', { withTimezone: true, mode: 'date' }),
		/** Fase 5 — when the supervisor last escalated the issue (badge only; nobody is messaged); null otherwise. */
		escalatedAt: timestamp('escalated_at', { withTimezone: true, mode: 'date' }),
		archived: boolean('archived').notNull().default(false),
		/** The `GetIssueTimeline` items, verbatim — the panel renders them; nothing here queries inside. */
		timeline: jsonb('timeline').notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
	},
	t => [
		enumCheck('panel_issues_status_check', t.status, Object.values(IssueStatus)),
		enumCheck('panel_issues_life_state_check', t.lifeState, Object.values(IssueLifeState)),
		index('panel_issues_thread_idx').on(t.threadId),
	],
)

/** When each owner's daemon last reported — what the panel shows as "sem contato há N min". */
export const panelDaemons = panelSchema.table('panel_daemons', {
	ownerId: text('owner_id').primaryKey(),
	lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' }).notNull(),
	/**
	 * Fase 4 (item 7) — the quota health as the daemon last reported it (`PanelHealthSchema`, JSON owned by the
	 * TS core, parsed on read): percentages and states only, never an absolute figure of the account. Per OWNER,
	 * beside `last_seen_at`: the health is the machine's and the account's, the same for every group.
	 * Null until a fase-4 daemon reported it.
	 */
	health: jsonb('health'),
})

/**
 * Fase 4 (item 5) — a BATCH of a group as the daemon last reported it (`BatchSchema`, JSON owned by the TS
 * core): the panel shows it at `/panel/g/<token>#L-31`. Replaced whole on each push, never queried inside.
 */
export const panelBatches = panelSchema.table(
	'panel_batches',
	{
		threadId: text('thread_id').notNull(),
		code: text('code').notNull(),
		ownerId: text('owner_id').notNull(),
		batch: jsonb('batch').notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
	},
	t => [primaryKey({ columns: [t.threadId, t.code] }), index('panel_batches_owner_idx').on(t.ownerId)],
)

/**
 * A person asked, from the panel, for a code to prove who they are (fase 2, item 6a). The row is the
 * REQUEST; the code is minted only when the daemon pulls it (`PUT /panel/roster`), and only its HMAC is
 * kept — the plain code exists in that one HTTP response and in the WhatsApp DM.
 */
export const panelCodeRequests = panelSchema.table(
	'panel_code_requests',
	{
		id: text('id').primaryKey(),
		ownerId: text('owner_id').notNull(),
		threadId: text('thread_id').notNull(),
		memberId: text('member_id').notNull(),
		requestedAt: timestamp('requested_at', { withTimezone: true, mode: 'date' }).notNull(),
		/** HMAC of `<id>:<code>`; null until the daemon pulled the request. */
		codeHash: text('code_hash'),
		issuedAt: timestamp('issued_at', { withTimezone: true, mode: 'date' }),
		expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
		/** Wrong tries so far — spent BEFORE comparing, capped at 5. */
		attempts: integer('attempts').notNull().default(0),
		usedAt: timestamp('used_at', { withTimezone: true, mode: 'date' }),
	},
	t => [
		index('panel_code_requests_member_idx').on(t.threadId, t.memberId, t.requestedAt),
		index('panel_code_requests_owner_idx').on(t.ownerId, t.requestedAt),
	],
)

/**
 * A browser that proved who it is (fase 2, item 6a). The cookie carries a random token; only its SHA-256
 * is here. `threadId`/`memberId` are the group it was opened on; `personId` (painel por pessoa), when the
 * member had one, makes the session count on every group of the SAME owner whose current roster has that
 * person. Rotating the link of the group it was opened on deletes it — everywhere.
 */
export const panelSessions = panelSchema.table(
	'panel_sessions',
	{
		tokenHash: text('token_hash').primaryKey(),
		ownerId: text('owner_id').notNull(),
		threadId: text('thread_id').notNull(),
		memberId: text('member_id').notNull(),
		/** The member's opaque person id when the session was opened (or promoted); null = this group only. */
		personId: text('person_id'),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
	},
	t => [index('panel_sessions_thread_idx').on(t.threadId), index('panel_sessions_owner_idx').on(t.ownerId, t.expiresAt)],
)

/**
 * Something an IDENTIFIED person asked for on the panel (fase 2, item 6b): pause, resume, steer or answer
 * a stop of one issue. The cloud only STORES the request — it decides nothing about the issue. The daemon
 * pulls it with the roster (`PUT /panel/roster`), executes it as that member and reports the outcome on
 * its next pull.
 *
 * `payload` is the action body as posted (the `kind`-discriminated `PanelActionBody`), read whole and
 * handed over whole. `sessionHash` is the device that asked — the per-device rate limit's key.
 */
export const panelActions = panelSchema.table(
	'panel_actions',
	{
		id: text('id').primaryKey(),
		ownerId: text('owner_id').notNull(),
		threadId: text('thread_id').notNull(),
		memberId: text('member_id').notNull(),
		sessionHash: text('session_hash').notNull(),
		kind: text('kind').$type<PanelActionKind>().notNull(),
		payload: jsonb('payload').notNull(),
		requestedAt: timestamp('requested_at', { withTimezone: true, mode: 'date' }).notNull(),
		/** When the daemon last pulled it — re-stamped if it is handed out again after no outcome came back. */
		deliveredAt: timestamp('delivered_at', { withTimezone: true, mode: 'date' }),
		/** DONE or REFUSED, from the daemon; null while pending. */
		outcome: text('outcome').$type<PanelActionOutcome>(),
		/** The refusal's error code. */
		outcomeCode: text('outcome_code'),
		outcomeAt: timestamp('outcome_at', { withTimezone: true, mode: 'date' }),
	},
	t => [
		enumCheck('panel_actions_kind_check', t.kind, Object.values(PanelActionKind)),
		enumCheck('panel_actions_outcome_check', t.outcome, Object.values(PanelActionOutcome)),
		index('panel_actions_owner_idx').on(t.ownerId, t.requestedAt),
		index('panel_actions_session_idx').on(t.sessionHash, t.requestedAt),
		index('panel_actions_thread_idx').on(t.threadId),
	],
)
