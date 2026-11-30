import { describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import type { HttpControllerRequest } from '@codm/core-typescript'
import { MockPanelWebBundle, MOCK_PANEL_ASSET, PanelWebBundle } from '../services/PanelWebBundle'
import { ProductConfig, ProductEnvSchema } from '@shared/config/ProductConfig'
import { PANEL_CSP, PanelPageController, panelCsp } from './PanelPage'
import { PanelAssetController } from './PanelAsset'

/**
 * THE PANEL PAGE (spec 2026-11-24 §6) — the React app's shell and its files, served by the cloud on the same
 * origin and path the group links already use.
 *
 * What must hold: the shell keeps every header the old page had (no referrer, no framing, no store, no index)
 * and adds a CSP that only lets this origin's files run; a file is served only by its exact built name — any
 * other value, a traversal attempt included, is a 404; and with no bundle built the page says what to run
 * instead of serving an empty document.
 */
const request = <P>(params: P) => ({ params, headers: {}, ctx: {} }) as unknown as HttpControllerRequest<unknown>

/** A bundle that was never built — the dev profile before `build:panel`. */
class NoBundle extends PanelWebBundle {
	shell(): undefined {
		return undefined
	}
	asset(): undefined {
		return undefined
	}
}

const page = (bundle: PanelWebBundle) => async () =>
	(await new PanelPageController(bundle).execute(request({ token: 'kq3pE1aV0m9xT2yR8wB5nC7dF4gH6jL1sZ0uQ3iO9eA' }))) as unknown as Response
const asset = async (file: string) =>
	(await new PanelAssetController(new MockPanelWebBundle()).execute(request({ file }))) as unknown as Response

describe('panel page — the shell', () => {
	it('serves the shell with the old headers and a same-origin CSP', async () => {
		const res = await page(new MockPanelWebBundle())()
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
		expect(res.headers.get('referrer-policy')).toBe('no-referrer')
		expect(res.headers.get('x-frame-options')).toBe('DENY')
		expect(res.headers.get('cache-control')).toBe('no-store')
		expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
		expect(res.headers.get('content-security-policy')).toBe(PANEL_CSP)
		expect(await res.text()).toContain(`/panel/assets/${MOCK_PANEL_ASSET}`)
	})

	it('lets only this origin run code — no inline script, no other host', () => {
		expect(PANEL_CSP).toContain("script-src 'self'")
		expect(PANEL_CSP).not.toMatch(/script-src[^;]*unsafe-inline/)
		expect(PANEL_CSP).toContain("frame-ancestors 'none'")
		expect(PANEL_CSP).toContain("connect-src 'self'")
	})

	// Spec 2026-11-30 §6/§7: the artifacts' images and videos come through a tunnel whose origin is declared config.
	it('opens img-src and media-src — and only those — to the declared artifact origins', () => {
		const directive = (csp: string, name: string) =>
			csp
				.split(';')
				.map(part => part.trim())
				.find(part => part.startsWith(`${name} `))
		const csp = panelCsp(['https://files.example.com', 'https://*.tunnel.example.net'])
		expect(directive(csp, 'img-src')).toBe("img-src 'self' data: https://files.example.com https://*.tunnel.example.net")
		expect(directive(csp, 'media-src')).toBe("media-src 'self' https://files.example.com https://*.tunnel.example.net")
		for (const name of ['default-src', 'script-src', 'connect-src', 'frame-ancestors'])
			expect(directive(csp, name)).not.toContain('example')
		// No origin declared: media stays this origin's alone.
		expect(directive(panelCsp([]), 'img-src')).toBe("img-src 'self' data:")
		expect(directive(panelCsp([]), 'media-src')).toBe("media-src 'self'")
		// The shell answers with the CSP built from the CONFIG — never a literal origin in the code.
		expect(PANEL_CSP).toBe(panelCsp(ProductConfig.env.CODM_PANEL_ARTIFACT_ORIGINS))
	})

	// The config is parsed once at import, so only a fresh process can prove the env is READ (a literal origin in
	// the code would pass every in-process check under the default env).
	it('a process booted with another CODM_PANEL_ARTIFACT_ORIGINS answers with that origin', () => {
		const run = Bun.spawnSync(
			[
				process.execPath,
				'-e',
				"import 'reflect-metadata'; const { PANEL_CSP } = await import('./src/panel/controllers/PanelPage'); console.log(PANEL_CSP)",
			],
			{
				cwd: resolve(import.meta.dir, '..', '..', '..'),
				env: { ...process.env, CODM_PANEL_ARTIFACT_ORIGINS: 'https://files.example.com' },
			},
		)
		const csp = run.stdout.toString()
		expect(csp).toContain("img-src 'self' data: https://files.example.com;")
		expect(csp).toContain("media-src 'self' https://files.example.com;")
		expect(csp).not.toContain('trycloudflare')
	})

	it('reads the origins as a comma list, defaults to the quick tunnel, and refuses what could break the header', () => {
		const origins = ProductEnvSchema.shape.CODM_PANEL_ARTIFACT_ORIGINS
		expect(origins.parse(undefined)).toEqual(['https://*.trycloudflare.com'])
		expect(origins.parse(' https://a.example.com , https://*.b.example.com:8443 ,')).toEqual([
			'https://a.example.com',
			'https://*.b.example.com:8443',
		])
		expect(origins.parse('')).toEqual([])
		for (const bad of [
			"https://a.example.com; script-src 'unsafe-inline'",
			'https://a.example.com/path',
			"'unsafe-inline'",
			'*',
			'javascript:alert(1)',
			'https://a.example.com https://b.example.com',
		])
			expect(origins.safeParse(bad).success).toBe(false)
	})

	it('without a built bundle answers 503 with what to run — never an empty page', async () => {
		const res = await page(new NoBundle())()
		expect(res.status).toBe(503)
		expect(await res.text()).toContain('build:panel')
	})
})

describe('panel page — the files', () => {
	it('serves a built file by its exact name, cached for good', async () => {
		const res = await asset(MOCK_PANEL_ASSET)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
		expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
		expect(res.headers.get('x-content-type-options')).toBe('nosniff')
	})

	it.each(['..', 'index.html', 'panel-mock.JS', '.env', 'panel-mock.js.map'])(
		'answers 404 for a name the build did not write (%s)',
		async file => {
			const res = await asset(file)
			expect(res.status).toBe(404)
		},
	)

	it('refuses a name with a separator before any lookup', () => {
		const params = new PanelAssetController(new MockPanelWebBundle()).inputSchema.shape.params
		for (const file of ['../.env', 'a/b.js', '%2e%2e%2fx', '..\\x']) expect(params.safeParse({ file }).success).toBe(false)
	})
})
