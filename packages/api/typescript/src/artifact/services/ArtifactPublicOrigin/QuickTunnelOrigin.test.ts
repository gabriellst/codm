import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { QuickTunnelOrigin } from './QuickTunnelOrigin'

/**
 * Discovery of the quick tunnel's hostname from cloudflared's metrics (spec §5/§9). Falsifier: concatenate
 * the raw hostname without the schema and `""`, `javascript:` or an http origin would become a link origin.
 */
describe('QuickTunnelOrigin', () => {
	/** What the stub answers on /quicktunnel next — a status and a body, or a hang. */
	let reply: { status: number; body: string } | 'hang' = { status: 200, body: '{}' }
	let calls = 0
	let stub: ReturnType<typeof Bun.serve>

	beforeAll(() => {
		stub = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			fetch: async request => {
				if (new URL(request.url).pathname !== '/quicktunnel') return new Response(null, { status: 404 })
				calls += 1
				const now = reply
				if (now === 'hang') return new Promise<Response>(() => undefined)
				return new Response(now.body, { status: now.status, headers: { 'Content-Type': 'application/json' } })
			},
		})
	})
	afterAll(() => {
		stub.stop(true)
	})

	class StubbedOrigin extends QuickTunnelOrigin {
		protected override metricsUrl(): string {
			return `http://127.0.0.1:${stub.port}`
		}
		protected override timeoutMs(): number {
			return 100
		}
	}

	it('a bare hostname becomes an https origin, and a schemed one is accepted as is', async () => {
		reply = { status: 200, body: JSON.stringify({ hostname: 'a-b.trycloudflare.com' }) }
		expect((await new StubbedOrigin().current())?.toString()).toBe('https://a-b.trycloudflare.com/')
		reply = { status: 200, body: JSON.stringify({ hostname: 'https://c-d.trycloudflare.com' }) }
		expect((await new StubbedOrigin().current())?.toString()).toBe('https://c-d.trycloudflare.com/')
	})

	it('a tunnel still coming up (""), an http or javascript: value, a 500, junk and a timeout give no origin', async () => {
		for (const body of [{ hostname: '' }, { hostname: 'http://x.test' }, { hostname: 'javascript:alert(1)' }, {}]) {
			reply = { status: 200, body: JSON.stringify(body) }
			expect(await new StubbedOrigin().current()).toBeUndefined()
		}
		reply = { status: 500, body: JSON.stringify({ hostname: 'a-b.trycloudflare.com' }) }
		expect(await new StubbedOrigin().current()).toBeUndefined()
		reply = { status: 200, body: 'not json' }
		expect(await new StubbedOrigin().current()).toBeUndefined()
		reply = 'hang'
		expect(await new StubbedOrigin().current()).toBeUndefined()
	})

	it('a success is cached; a failure is asked again on the next call', async () => {
		const origin = new StubbedOrigin()
		reply = { status: 500, body: '' }
		calls = 0
		expect(await origin.current()).toBeUndefined()
		reply = { status: 200, body: JSON.stringify({ hostname: 'e-f.trycloudflare.com' }) }
		expect((await origin.current())?.hostname).toBe('e-f.trycloudflare.com')
		reply = { status: 200, body: JSON.stringify({ hostname: 'g-h.trycloudflare.com' }) }
		expect((await origin.current())?.hostname).toBe('e-f.trycloudflare.com')
		expect(calls).toBe(2)
	})
})
