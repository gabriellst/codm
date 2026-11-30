import type { DependencyContainer } from 'tsyringe-neo'
import { LoggingService, resolve } from '@codm/core-typescript'
import { ArtifactLinkServer } from './services/ArtifactLinkServer'

/**
 * O CICLO DE VIDA DO CONTEXTO `artifact` (fase 6, artefatos via túnel) — o listener público dos links
 * assinados.
 *
 * Com `CODM_ARTIFACT_ORIGIN=off` (default) o binding é o `NoArtifactLinkServer` e nada abre porta: a
 * decisão é da tabela `ARTIFACT_ORIGIN_SOURCES`, não de um `if` aqui.
 *
 * ── por que o `start` engole a falha de bind ─────────────────────────────────────────────────────
 * `BoundedContext.startAll` ABORTA o boot quando um `start` lança. O daemon existe para o WhatsApp; a
 * porta 47331 ocupada não pode derrubá-lo. A falha vira aviso, o listener fica `listening = false`, e o
 * `ArtifactAccess` simplesmente não emite URL de proxy até o próximo boot.
 */
export const start = async (container: DependencyContainer): Promise<void> => {
	// The resolve is INSIDE the guard too: with the origin on it builds the real listener and its whole
	// dependency chain, and a throw there would abort the boot just the same.
	try {
		await resolve(container, ArtifactLinkServer).start()
	} catch (error) {
		resolve(container, LoggingService).warn({
			content: {
				message: 'artifact link listener did not start — panel artifacts get no proxy links until the next boot',
				error: error instanceof Error ? error.message : String(error),
			},
		})
	}
}

export const shutdown = async (container: DependencyContainer): Promise<void> => {
	await resolve(container, ArtifactLinkServer).stop()
}
