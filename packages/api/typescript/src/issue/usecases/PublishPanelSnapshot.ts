import { injectable } from 'tsyringe-neo'
import { createHash } from 'node:crypto'
import { and, eq, gt, isNull, or } from 'drizzle-orm'
import { Handler, LibSqlDatabaseDriver, LoggingService, z } from '@codm/core-typescript'
import { issues, threads } from '@codm/contracts/db'
import { IssueStatus } from '@codm/contracts-typescript/wire/enums'
import { ArtifactAccess } from '@artifact/services/ArtifactAccess'
import { PanelPublisher, type PanelIssueSnapshot } from '../services/PanelPublisher'
import { lifeStateByIssue } from '../utils/issueLifeState'
import { providerWaitByIssue } from '../utils/providerWaitByIssue'
import { assembleIssueTimeline } from '../utils/issueTimeline'

export const PublishPanelSnapshotInputSchema = z.object({})
export const PublishPanelSnapshotOutputSchema = z.object({
	/** Whether a batch went out (false: not logged in, or the cloud could not be reached). */
	sent: z.boolean(),
	groups: z.number().int(),
	issues: z.number().int(),
})

/**
 * How long an archived issue keeps being reported — long enough for the panel to drop its card. A COMPLETED one is
 * reported past it (the panel's "Concluída" lists every finished task, archived after 24h or not); once sent it is
 * settled and only looked at again every SETTLED_RECHECK_MS (its artifact links are re-signed per 6 h bucket).
 */
const ARCHIVED_REPORT_WINDOW_MS = 48 * 60 * 60 * 1000
const SETTLED_RECHECK_MS = 60 * 60 * 1000
/** The cloud accepts at most this many timeline items per issue; the newest are kept. */
const TIMELINE_LIMIT = 2000
/** The cloud accepts at most this many issues per sync; the rest go on the next run. */
const BATCH_LIMIT = 500

/**
 * Push the board to the cloud panel (fase 1, `.specs/2026-11-13-painel-na-nuvem-design.md`), every 15 s.
 *
 * Every run sends the groups (which is also the daemon's heartbeat — "sem contato há N min" on the panel)
 * and only the issues whose card or timeline CHANGED since they were last sent, by fingerprint. A restart
 * forgets the fingerprints and resends everything once; the cloud's upserts make that harmless.
 *
 * Not logged in → nothing is sent and nothing is remembered. A cloud that cannot be reached is logged as a
 * warning and retried on the next run; it never fails the job queue.
 */
@injectable()
export class PublishPanelSnapshot extends Handler<typeof PublishPanelSnapshotInputSchema, typeof PublishPanelSnapshotOutputSchema> {
	readonly name = 'publish_panel_snapshot' as const
	readonly inputSchema = PublishPanelSnapshotInputSchema
	readonly outputSchema = PublishPanelSnapshotOutputSchema

	static readonly repeat = { every: 15 * 1000 }

	constructor(
		private readonly driver: LibSqlDatabaseDriver,
		private readonly publisher: PanelPublisher,
		private readonly artifactAccess: ArtifactAccess,
		private readonly logging: LoggingService,
	) {
		super()
	}

	protected async handle(): Promise<this['output']> {
		const archivedWindowStart = new Date(Date.now() - ARCHIVED_REPORT_WINDOW_MS)
		const reported = await this.driver.db
			.select({
				issueId: issues.id,
				threadId: issues.threadId,
				key: issues.key,
				title: issues.title,
				status: issues.status,
				archived: issues.archived,
				updatedAt: issues.updatedAt,
				threadName: threads.contactDisplayName,
			})
			.from(issues)
			.innerJoin(threads, and(eq(issues.threadId, threads.id), isNull(threads.deletedAt)))
			.where(or(eq(issues.archived, false), eq(issues.status, IssueStatus.COMPLETED), gt(issues.updatedAt, archivedWindowStart)))
		// An archived issue past the window is settled: looked at only when due (`settledDue`).
		const lookNow = new Date()
		const rows = reported.filter(
			row => !(row.archived && row.updatedAt <= archivedWindowStart) || this.publisher.settledDue(row.issueId, lookNow, SETTLED_RECHECK_MS),
		)

		const groups = [...new Map(reported.map(row => [row.threadId, { threadId: row.threadId, name: row.threadName }])).values()]
		const [life, waiting] = await Promise.all([
			lifeStateByIssue(
				this.driver,
				rows.map(row => ({ issueId: row.issueId, status: row.status as IssueStatus })),
			),
			providerWaitByIssue(this.driver),
		])

		const changed: { snapshot: PanelIssueSnapshot; fingerprint: string }[] = []
		const now = new Date()
		for (const row of rows) {
			const lifeState = life.get(row.issueId)
			if (!lifeState) continue
			// The artifacts' `access` links (fase 6) go in BEFORE the fingerprint: a link is part of what the
			// cloud holds, so a new 6 h bucket or a new tunnel hostname resends the issue — and a link that did
			// not change does not. Signed links are bucketed, so this is not a resend every 15 s.
			const timeline = await this.artifactAccess.decorate(
				(await assembleIssueTimeline(this.driver, row.issueId, row.title)).slice(-TIMELINE_LIMIT),
				now,
			)
			const card = {
				issueId: row.issueId,
				threadId: row.threadId,
				key: row.key,
				title: row.title,
				status: row.status as IssueStatus,
				lifeState,
				waitingForProviderUntil: waiting.get(row.issueId)?.toISOString(),
				archived: row.archived,
				timeline,
			}
			const fingerprint = createHash('sha1').update(JSON.stringify(card)).digest('hex')
			if (this.publisher.changed(row.issueId, fingerprint))
				changed.push({ snapshot: { ...card, updatedAt: now.toISOString() }, fingerprint })
		}
		const batch = changed.slice(0, BATCH_LIMIT)

		try {
			const result = await this.publisher.publish({ groups, issues: batch.map(item => item.snapshot) })
			if (result === undefined) return { sent: false, groups: groups.length, issues: 0 }
			for (const item of batch) this.publisher.rememberSent(item.snapshot.issueId, item.fingerprint)
			return { sent: true, groups: groups.length, issues: batch.length }
		} catch (error) {
			this.logging.warn({
				content: {
					message: 'panel sync failed — the next run retries',
					error: error instanceof Error ? error.message : String(error),
				},
			})
			return { sent: false, groups: groups.length, issues: 0 }
		}
	}
}
