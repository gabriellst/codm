import { afterAll, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as schema from '@codm/contracts/db'
import { migrationsDir } from '@codm/contracts/db/migrations'
import { LibSqlDriver, removeTempDirWhenFree } from '@codm/core-typescript'
import { AskAnswerKind, StopKind, StopResolution } from '@codm/contracts-typescript/wire/enums'
import { LibSqlThreadRepository } from '../../src/thread/repositories/ThreadRepository/LibSqlThreadRepository'

/**
 * 0.13.6 — the daemon BOOTS on the three databases the 0.13 line meets in the field, now that it carries
 * main's migrations 0036–0038 byte for byte (`.specs/2026-11-30-perguntas-com-recomendada-design.md`, "Banco"):
 *
 *   (a) a FRESH install — every migration applies, 0000 through 0038;
 *   (b) a database STOPPED AT 0035 — every install that only ever ran the 0.9/0.13 line — with real rows in
 *       the tables 0036–0038 rebuild or backfill: they apply, and every row survives;
 *   (c) a database where 0036–0038 are ALREADY in the ledger — the VPS, which ran 0.12 (main) before the
 *       rollback: the ledger matches by FILE NAME, so they are a no-op and nothing is applied twice.
 *
 * "Boots" is what the daemon does first: the real boot migrator (`LibSqlDriver.runMigrations`) over the
 * committed bytes, then reads through the real `LibSqlThreadRepository` (every Drizzle-declared stop column,
 * the ask JSON parsed by the core's schema). Seeds go through `bun:sqlite` on the same file — a third
 * implementation, owned by neither applier (the `concurrent-boot` suite's reasoning).
 */
const files = readdirSync(migrationsDir)
	.filter(name => name.endsWith('.sql'))
	.sort()
const FIRST_NEW = files.find(name => name.startsWith('0036_'))

const dirs: string[] = []
afterAll(() => {
	for (const dir of dirs) removeTempDirWhenFree(dir)
})

const T0 = 1_763_000_000_000
const OWNER = '00000000-0000-4000-8000-000000000001'
const THREAD = '00000000-0000-4000-8000-0000000000a1'
const ISSUE = '00000000-0000-4000-8000-0000000000b1'

/** A scratch install: its own migrations folder (staged from the committed one) and its own database file. */
function scratch(): { staged: string; dbPath: string } {
	const dir = mkdtempSync(join(tmpdir(), 'codm-0136-'))
	dirs.push(dir)
	const staged = join(dir, 'migrations')
	mkdirSync(staged)
	return { staged, dbPath: join(dir, 'codm.db') }
}

function stage(staged: string, names: readonly string[]): void {
	for (const name of names) copyFileSync(join(migrationsDir, name), join(staged, name))
}

/** The daemon's boot: the real migrator over `staged`, then the driver every repository reads through. */
async function boot(staged: string, dbPath: string): Promise<LibSqlDriver> {
	const driver = new LibSqlDriver({ schema, migrationsDir: staged, dbPath })
	await driver.runMigrations()
	return driver
}

const ledger = (dbPath: string): string[] => {
	const db = new Database(dbPath)
	const names = (db.query('SELECT `name` FROM `_sqlite_migrations` ORDER BY `name`').all() as { name: string }[]).map(row => row.name)
	db.close()
	return names
}

/** What an install of the 0.13 line has in the tables 0036–0038 rebuild or backfill. */
function seedA013Install(db: Database): void {
	db.prepare(
		'INSERT INTO `issue_issues` (`id`,`owner_id`,`thread_id`,`key`,`title`,`status`,`provider`,`completed_at`,`created_at`,`updated_at`) VALUES (?,?,?,?,?,?,?,?,?,?)',
	).run(ISSUE, OWNER, THREAD, 'video-na-landing-19', 'a task', 'WORKING', 'CLAUDE_CODE', null, T0, T0)
	const stop = db.prepare(
		'INSERT INTO `issue_stops` (`id`,`owner_id`,`issue_id`,`thread_id`,`kind`,`title`,`detail`,`raised_at`,`resolution`,`resolved_at`) VALUES (?,?,?,?,?,?,?,?,?,?)',
	)
	stop.run(
		'00000000-0000-4000-8000-0000000000d1',
		OWNER,
		ISSUE,
		THREAD,
		'HUMAN_REQUESTED',
		'Qual o prazo?',
		'Qual o prazo?',
		T0,
		null,
		null,
	)
	stop.run('00000000-0000-4000-8000-0000000000d2', OWNER, ISSUE, THREAD, 'APPROVAL_NEEDED', 'Aprova?', '', T0 + 1, 'APPROVE', T0 + 2)
	db.prepare(
		'INSERT INTO `thread_panel_actions` (`id`,`owner_id`,`thread_id`,`kind`,`outcome`,`outcome_code`,`executed_at`,`reported_at`) VALUES (?,?,?,?,?,?,?,?)',
	).run('00000000-0000-4000-8000-0000000000e1', OWNER, THREAD, 'ANSWER_STOP', 'DONE', null, T0, null)
	const item = db.prepare(
		'INSERT INTO `agent_mailbox` (`id`,`owner_id`,`target_kind`,`target_id`,`kind`,`payload`,`dedup_key`,`created_at`,`lease_until`) VALUES (?,?,?,?,?,?,?,?,?)',
	)
	// A queue item deferred far into the future (the provider's limit), a declaration reminder, a plain one.
	item.run('m-deferred', OWNER, 'THREAD', THREAD, 'OPERATOR_MESSAGE', '{}', 'd-1', T0, Date.now() + 3_600_000)
	item.run('m-reminder', OWNER, 'ISSUE', ISSUE, 'STEER', '{"declarationReminder":true,"text":"declare"}', 'd-2', T0, null)
	item.run('m-work', OWNER, 'ISSUE', ISSUE, 'WORK', '{}', 'd-3', T0, null)
}

describe('0.13.6 — the daemon boots on every database the 0.13 line meets', () => {
	it('(a) a fresh database: every migration applies, through 0038, and the stop columns are all there', async () => {
		const { staged, dbPath } = scratch()
		stage(staged, files)

		const driver = await boot(staged, dbPath)

		expect(ledger(dbPath)).toEqual(files)
		expect(files.at(-1)).toStartWith('0038_')
		const repo = new LibSqlThreadRepository(driver)
		expect(await repo.openStops(THREAD)).toEqual([])
		expect(await repo.nextAskSeq(ISSUE)).toBe(1)
	})

	it('(b) a database stopped at 0035, with real rows: 0036–0038 apply and every row survives', async () => {
		if (!FIRST_NEW) throw new Error('migration 0036 is not committed')
		const { staged, dbPath } = scratch()
		const upTo0035 = files.filter(name => name < FIRST_NEW)
		expect(upTo0035.at(-1)).toStartWith('0035_')
		stage(staged, upTo0035)
		await boot(staged, dbPath)

		const writer = new Database(dbPath)
		seedA013Install(writer)
		writer.close()

		// The 0.13.6 daemon arrives with the whole committed folder.
		stage(staged, files)
		const driver = await boot(staged, dbPath)
		expect(ledger(dbPath)).toEqual(files)

		const repo = new LibSqlThreadRepository(driver)
		const open = await repo.openStops(THREAD)
		expect(open.map(stop => [stop.stopId, stop.kind, stop.ask, stop.seq])).toEqual([
			['00000000-0000-4000-8000-0000000000d1', StopKind.HUMAN_REQUESTED, undefined, undefined],
		])
		const answered = await repo.findStop('00000000-0000-4000-8000-0000000000d2')
		expect(answered?.resolution).toBe(StopResolution.APPROVE)

		const read = new Database(dbPath)
		expect(read.query('SELECT `kind`,`outcome` FROM `thread_panel_actions`').all()).toEqual([{ kind: 'ANSWER_STOP', outcome: 'DONE' }])
		expect(read.query('SELECT `id`,`claim_class`,`defer_cause` FROM `agent_mailbox` ORDER BY `id`').all()).toEqual([
			{ id: 'm-deferred', claim_class: 'OPERATOR', defer_cause: 'PROVIDER_LIMIT' },
			{ id: 'm-reminder', claim_class: 'REMINDER', defer_cause: null },
			{ id: 'm-work', claim_class: 'WORK', defer_cause: null },
		])
		expect(read.query('SELECT `issue_id`,`priority` FROM `agent_issue_attributes`').all()).toEqual([
			{ issue_id: ISSUE, priority: 'NORMAL' },
		])
		read.close()

		// And the 0.13.6 write path works on the upgraded file: the first ask of the issue is number 1.
		expect(await repo.nextAskSeq(ISSUE)).toBe(1)
	})

	it('(c) a database where 0036–0038 are already in the ledger (the VPS, after 0.12): nothing is applied twice', async () => {
		const { staged, dbPath } = scratch()
		stage(staged, files)
		await boot(staged, dbPath)

		// What 0.12 left behind: an answered question with its ask, number and deadline.
		const writer = new Database(dbPath)
		writer
			.prepare(
				'INSERT INTO `issue_stops` (`id`,`owner_id`,`issue_id`,`thread_id`,`kind`,`title`,`detail`,`raised_at`,`resolution`,`resolved_at`,`ask`,`answer`,`seq`,`due_at`,`ask_entry_id`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
			)
			.run(
				'00000000-0000-4000-8000-0000000000f1',
				OWNER,
				ISSUE,
				THREAD,
				'QUESTION_ASKED',
				'Uma tarefa fez uma pergunta',
				'Publico?',
				T0,
				'DEFAULT_APPLIED',
				T0 + 900_000,
				JSON.stringify({
					question: 'Publico?',
					options: [
						{ id: 'yes', label: 'Sim' },
						{ id: 'no', label: 'Não' },
					],
					default: { kind: 'OPTION', optionId: 'yes' },
					effects: [],
				}),
				JSON.stringify({ kind: 'DEFAULT', default: { kind: 'OPTION', optionId: 'yes' } }),
				1,
				T0 + 900_000,
				'00000000-0000-4000-8000-0000000000f2',
			)
		writer.close()
		const before = ledger(dbPath)

		// The 0.13.6 daemon boots again on it — a second pass over the same names is a no-op, never a re-run
		// (0036/0038 rebuild `issue_stops`: running them twice would fail, or worse, drop what 0.12 wrote).
		const driver = await boot(staged, dbPath)

		expect(ledger(dbPath)).toEqual(before)
		const stop = await new LibSqlThreadRepository(driver).findStop('00000000-0000-4000-8000-0000000000f1')
		expect(stop?.kind).toBe(StopKind.QUESTION_ASKED)
		expect(stop?.resolution).toBe(StopResolution.DEFAULT_APPLIED)
		expect(stop?.ask?.default).toEqual({ kind: AskAnswerKind.OPTION, optionId: 'yes' })
		expect(stop?.answer?.kind).toBe(AskAnswerKind.DEFAULT)
		expect(stop?.askEntryId).toBe('00000000-0000-4000-8000-0000000000f2')
		expect(await new LibSqlThreadRepository(driver).nextAskSeq(ISSUE)).toBe(2)
	})
})
