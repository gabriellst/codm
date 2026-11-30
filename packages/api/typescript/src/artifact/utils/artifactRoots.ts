import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { and, eq } from 'drizzle-orm'
import type { LibSqlDatabaseDriver } from '@codm/core-typescript'
import { threads, workspaces } from '@codm/contracts/db'

/**
 * WHERE AN ARTIFACT'S BYTES MAY COME FROM, for the public link listener (fase 6, spec §5/§7).
 *
 * The `ref` of an artifact is any string up to 2048 that an agent wrote via MCP — there was no containment
 * while it was only local, and the tunnel would make it public. So a ref is served only when its REALPATH
 * (never the raw ref: a symlink is followed before it is judged) lies inside:
 *   - the realpath of the artifact's OWN thread's workspace, but NOT inside the data dir (a workspace that
 *     is an ancestor of `<dataDir>` — the home dir, say — must not expose `codm.db` or `*.key`), or
 *   - the realpath of `<dataDir>/media` (what `MediaStore` stages).
 * and no segment of it is on the deny table.
 */
export interface ArtifactRoots {
	/** realpath of the thread's workspace; absent when it has no row or no longer exists. */
	workspace?: string
	/** realpath of `<dataDir>/media`; absent when it does not exist yet. */
	media?: string
	/** realpath of `<dataDir>` — excluded even inside the workspace, except for `media`. */
	dataDir?: string
}

/**
 * Names that are never served, wherever they sit inside an allowed root — secrets an agent could have
 * recorded by mistake. A heuristic, and declared as one (spec §12): a secret with an innocent name passes.
 */
export const ARTIFACT_SERVE_DENY = {
	/** Any directory (or file) segment with one of these exact names. */
	segments: ['.ssh', '.gnupg', '.aws', '.git'],
	/** File names, by shape. */
	names: [/^\.env/i, /\.pem$/i, /\.key$/i, /^id_rsa/i, /^id_ed25519/i],
} as const

const realpathOrUndefined = (path: string): Promise<string | undefined> => realpath(path).catch(() => undefined)

/** The roots for an artifact of `threadId`, all realpaths. Reads the thread's workspace path. */
export async function artifactRootsOf(driver: LibSqlDatabaseDriver, threadId: string, dataDir: string): Promise<ArtifactRoots> {
	const [row] = await driver.db
		.select({ path: workspaces.path })
		.from(threads)
		.innerJoin(workspaces, and(eq(workspaces.id, threads.workspaceId), eq(workspaces.ownerId, threads.ownerId)))
		.where(eq(threads.id, threadId))
		.limit(1)
	const [workspace, media, realDataDir] = await Promise.all([
		row ? realpathOrUndefined(row.path) : Promise.resolve(undefined),
		realpathOrUndefined(join(dataDir, 'media')),
		realpathOrUndefined(dataDir),
	])
	return { workspace, media, dataDir: realDataDir }
}

/** The ref's realpath and size when it names a regular file; `undefined` when it is gone or is not a file. */
export async function realFileOf(ref: string): Promise<{ realPath: string; size: number } | undefined> {
	if (!isAbsolute(ref)) return undefined
	const realPath = await realpathOrUndefined(ref)
	if (realPath === undefined) return undefined
	const stats = await stat(realPath).catch(() => undefined)
	return stats?.isFile() ? { realPath, size: stats.size } : undefined
}

/** Strictly inside `root` — separator-aware, so `/w/app-secrets` is not inside `/w/app`. */
export function containedIn(path: string, root: string | undefined): boolean {
	if (root === undefined) return false
	const rel = relative(root, path)
	return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

/** Whether the realpath is inside an allowed root (see the module docblock). */
export function insideArtifactRoots(realPath: string, roots: ArtifactRoots): boolean {
	return containedIn(realPath, roots.media) || (containedIn(realPath, roots.workspace) && !containedIn(realPath, roots.dataDir))
}

/** Whether any segment of the realpath, or its file name, is on the deny table. */
export function deniedByName(realPath: string): boolean {
	const segments: readonly string[] = ARTIFACT_SERVE_DENY.segments
	const name = basename(realPath)
	return realPath.split(sep).some(segment => segments.includes(segment)) || ARTIFACT_SERVE_DENY.names.some(pattern => pattern.test(name))
}
