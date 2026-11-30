import { injectable } from 'tsyringe-neo'
import type { HttpControllerRequest, HttpMiddlewareResponse, Middleware } from '@codm/core-typescript'
import { PANEL_IDENTITY } from '../utils/panelIdentity'

/** Which panel cookie lands on which `ctx` key — the per-group device cookie and the person cookie. */
const PANEL_COOKIES = [
	{ name: PANEL_IDENTITY.cookieName, ctxKey: 'panelDevice' },
	{ name: PANEL_IDENTITY.personCookieName, ctxKey: 'panelPerson' },
] as const

/**
 * Reads the panel cookies (fase 2, item 6a; the person cookie: painel por pessoa) off the raw request and
 * stamps them on `ctx.panelDevice` / `ctx.panelPerson`.
 *
 * Controllers only see `body/query/params/ctx`, so a cookie reaches a use case the way the session does:
 * a middleware puts it in `ctx`. It decides nothing — no cookie, or a stale one, is simply "nobody",
 * which the use case answers. Never refuses a request.
 */
@injectable()
export class PanelDeviceMiddleware implements Middleware {
	async execute(request: HttpControllerRequest<unknown>): Promise<HttpMiddlewareResponse<void>> {
		const parts = (request.raw.headers.get('cookie') ?? '').split(';').map(part => part.trim())
		const found: Record<string, string> = {}
		for (const { name, ctxKey } of PANEL_COOKIES) {
			const value = parts.find(part => part.startsWith(`${name}=`))?.slice(name.length + 1)
			if (value) found[ctxKey] = value
		}
		request.ctx = { ...request.ctx, ...found }
		return {}
	}
}
