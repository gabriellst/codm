import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArtifactKind } from '@codm/contracts-typescript/wire/enums'
import { type ArtifactRoots, containedIn, deniedByName, realFileOf } from './artifactRoots'
import { servable } from './servePolicy'

/**
 * What may cross the tunnel (spec §5/§7/§8). The layout puts the data dir INSIDE the workspace on purpose
 * (a workspace = the home dir), so "outside the data dir" is measured rather than true by construction.
 *
 * Falsifiers: judge containment on the raw `ref` instead of its realpath and the symlink to `/etc/passwd`
 * (or to `codm.db`) is served; compare paths by string prefix and `/w/app-secrets` passes as inside
 * `/w/app`; drop the mime check and an IMAGE named `.html` is served inline.
 */
describe('servable — roots, deny, mime', () => {
	let scratch: string
	let roots: ArtifactRoots
	let file: (relativePath: string, body?: string) => string

	beforeAll(() => {
		// realpath: macOS tmp is `/var/…` → `/private/var/…`; roots are realpaths, as in production.
		scratch = realpathSync(mkdtempSync(join(tmpdir(), 'artifact-serve-')))
		const workspace = join(scratch, 'home')
		const dataDir = join(workspace, '.codm-data')
		mkdirSync(join(dataDir, 'media'), { recursive: true })
		mkdirSync(join(workspace, 'shots'), { recursive: true })
		mkdirSync(join(workspace, '.ssh'), { recursive: true })
		mkdirSync(join(scratch, 'home-secrets'), { recursive: true })
		file = (relativePath, body = 'x') => {
			const path = join(scratch, relativePath)
			writeFileSync(path, body)
			return path
		}
		roots = { workspace, media: join(dataDir, 'media'), dataDir }
	})
	afterAll(() => rmSync(scratch, { recursive: true, force: true }))

	const judge = async (kind: ArtifactKind, ref: string) => {
		const real = await realFileOf(ref)
		return real === undefined ? 'MISSING' : servable({ kind, realPath: real.realPath }, roots)
	}

	it('a screenshot in the workspace and a staged media file are served inline with their mime', async () => {
		expect(await judge(ArtifactKind.IMAGE, file('home/shots/tela.png'))).toEqual({
			servable: true,
			contentType: 'image/png',
			disposition: 'inline',
			fileName: 'tela.png',
		})
		expect(await judge(ArtifactKind.VIDEO, file('home/.codm-data/media/abc.mp4'))).toMatchObject({
			servable: true,
			contentType: 'video/mp4',
		})
		expect(await judge(ArtifactKind.FILE, file('home/shots/relatorio.pdf'))).toMatchObject({ servable: true, disposition: 'attachment' })
	})

	it('the rest of the data dir is never served, even though the workspace contains it', async () => {
		expect(await judge(ArtifactKind.FILE, file('home/.codm-data/codm.db'))).toEqual({ servable: false })
		expect(await judge(ArtifactKind.FILE, file('home/.codm-data/cloud-session.json'))).toEqual({ servable: false })
	})

	it('a sibling with a common prefix, `../` and a symlink out of the roots are not served', async () => {
		expect(await judge(ArtifactKind.FILE, file('home-secrets/a.pdf'))).toEqual({ servable: false })
		expect(await judge(ArtifactKind.FILE, join(scratch, 'home/shots/../../home-secrets/a.pdf'))).toEqual({ servable: false })

		const passwd = join(scratch, 'home/shots/passwd.png')
		symlinkSync('/etc/passwd', passwd)
		expect(await judge(ArtifactKind.FILE, passwd)).toEqual({ servable: false })

		const db = join(scratch, 'home/shots/db.png')
		symlinkSync(file('home/.codm-data/codm2.db'), db)
		expect(await judge(ArtifactKind.IMAGE, db)).toEqual({ servable: false })
	})

	it('a symlink is judged by its target: an innocent name pointing at an .html is no image', async () => {
		const page = file('home/shots/page.html', '<script>alert(1)</script>')
		const disguised = join(scratch, 'home/shots/disguised.png')
		symlinkSync(page, disguised)
		expect(await judge(ArtifactKind.IMAGE, disguised)).toEqual({ servable: false })
		expect(await judge(ArtifactKind.IMAGE, page)).toEqual({ servable: false })
	})

	it('the deny table: .env*, keys, .ssh/.git segments', async () => {
		expect(await judge(ArtifactKind.FILE, file('home/shots/.env'))).toEqual({ servable: false })
		expect(await judge(ArtifactKind.FILE, file('home/shots/.env.local'))).toEqual({ servable: false })
		expect(await judge(ArtifactKind.FILE, file('home/shots/server.pem'))).toEqual({ servable: false })
		expect(await judge(ArtifactKind.FILE, file('home/shots/id_ed25519'))).toEqual({ servable: false })
		expect(await judge(ArtifactKind.FILE, file('home/.ssh/config.txt'))).toEqual({ servable: false })
		expect(deniedByName('/w/app/.git/config')).toBe(true)
		expect(deniedByName('/w/app/shots/gitlog.png')).toBe(false)
	})

	it('LINK is never proxied, a relative ref is never resolved, and a missing file is missing', async () => {
		expect(await judge(ArtifactKind.LINK, file('home/shots/link.png'))).toEqual({ servable: false })
		expect(await realFileOf('home/shots/tela.png')).toBeUndefined()
		expect(await realFileOf(join(scratch, 'home/shots/nope.png'))).toBeUndefined()
		expect(await realFileOf(join(scratch, 'home/shots'))).toBeUndefined()
	})

	it('containedIn is strict and separator-aware', () => {
		expect(containedIn('/w/app/a.png', '/w/app')).toBe(true)
		expect(containedIn('/w/app', '/w/app')).toBe(false)
		expect(containedIn('/w/app-secrets/a.png', '/w/app')).toBe(false)
		expect(containedIn('/w/a.png', '/w/app')).toBe(false)
		expect(containedIn('/w/app/a.png', undefined)).toBe(false)
	})
})
