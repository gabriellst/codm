import { injectable } from 'tsyringe-neo'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { Config, resolveDataDir } from '@codm/core-typescript'
import { ArtifactLinkSigner } from './ArtifactLinkSigner'

const KEY_FILENAME = 'artifact-link.key'
const KEY_BYTES = 32

/**
 * The real key: 32 random bytes in `<CODM_DATA_DIR>/artifact-link.key` (0600), created on first use — the
 * `FilePanelMemberKey` mold. A file and not a table: nothing to migrate, nothing for the Go gateway to
 * mirror. Deleting it invalidates every link out there at once; the next panel sync re-signs them.
 */
@injectable()
export class HmacArtifactLinkSigner extends ArtifactLinkSigner {
	private cached: Buffer | undefined

	protected key(): Buffer {
		this.cached ??= this.loadOrCreate()
		return this.cached
	}

	/** Where the key lives. A method so the key-file test can point it at a scratch dir. */
	protected dataDir(): string {
		return resolveDataDir(Config.env.CODM_DATA_DIR)
	}

	private loadOrCreate(): Buffer {
		const dir = this.dataDir()
		const path = join(dir, KEY_FILENAME)
		try {
			const existing = readFileSync(path)
			if (existing.length === KEY_BYTES) return existing
		} catch {
			// Absent on first use — created below.
		}
		mkdirSync(dir, { recursive: true })
		const key = randomBytes(KEY_BYTES)
		// `mode` only applies on creation; chmod afterwards so a pre-existing bad file is tightened too.
		writeFileSync(path, key, { mode: 0o600 })
		chmodSync(path, 0o600)
		return key
	}
}
