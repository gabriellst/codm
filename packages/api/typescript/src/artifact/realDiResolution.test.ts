import { describe, expect, it } from 'bun:test'
import { container } from 'tsyringe-neo'
import { asInjectionToken, registerAll } from '@codm/core-typescript'
import { LIBSQL_DB_REGISTRY } from '@shared/registry'
import { ALL_REGISTRIES } from '@generated/registries.generated'
import { ArtifactAccess } from './services/ArtifactAccess'
import { BunArtifactLinkServer } from './services/ArtifactLinkServer'
import { ARTIFACT_ORIGIN_SOURCES, DeclaredArtifactSourcePolicy } from './services/ArtifactPublicOrigin'
import { HmacArtifactLinkSigner } from './services/ArtifactLinkSigner'

/**
 * The `real` bindings of the tunnel (fase 6) that no other suite constructs: `ProductConfig` freezes at
 * import, so in-process suites only ever run the `off` row. Here every class of EVERY row of
 * `ARTIFACT_ORIGIN_SOURCES` is built from the real container — the listener with its whole chain
 * (use case → repository → driver, HMAC signer), each origin, and the decorator the panel sync calls.
 * Construction only: nothing binds a port, and the key file is created lazily on the first signature.
 */
describe('artifact real-env DI resolution — every source row constructs', () => {
	const realContainer = () => {
		const child = container.createChildContainer()
		registerAll(child, [...ALL_REGISTRIES.real, ...LIBSQL_DB_REGISTRY.real])
		return child
	}

	it('each origin and each server class of the sources table resolves', () => {
		const child = realContainer()
		for (const row of Object.values(ARTIFACT_ORIGIN_SOURCES)) {
			expect(child.resolve(asInjectionToken(row.origin))).toBeInstanceOf(row.origin)
			expect(child.resolve(asInjectionToken(row.server))).toBeInstanceOf(row.server)
		}
		expect(child.resolve(BunArtifactLinkServer).listening).toBe(false)
	})

	it('the decorator, the HMAC signer and the declared policy resolve', () => {
		const child = realContainer()
		expect(child.resolve(ArtifactAccess)).toBeInstanceOf(ArtifactAccess)
		expect(child.resolve(HmacArtifactLinkSigner)).toBeInstanceOf(HmacArtifactLinkSigner)
		expect(child.resolve(DeclaredArtifactSourcePolicy).shareLinks).toBe(false)
	})
})
