import type { ContextDecl } from '@codm/contracts/context'

export default {
	/** Trabalho LOCAL: desktop, SQLite compartilhado com o sidecar Go. */
	placement: [{ when: { deployment: 'local' }, infra: { db: 'libsql' } }],

	kind: 'domain',
	consumes: {
		thread:
			'RecordArtifact validates the target thread exists via ThreadRepository (the artifact catalog is a sink, not the owner). SendArtifact ("envio de artefatos pelo canal" design) extends this: ThreadRepository resolves channelId/contactExternalId for the LINK text path, ChannelSender reads capabilities.media (services surface), and the enqueue of both delivery commands (deliver_channel_message for LINK, deliver_channel_attachment for media) crosses through thread/services/ArtifactDelivery — a free-function ignition seam, same shape as beginTypingPresence, because CROSS_CONTEXT_POLICY forbids importing thread/usecases directly.',
		issue:
			'RecordArtifact validates the optional issue exists via IssueRepository (same sink posture). SendArtifact refuses to deliver the artifact of a HELD issue through IssueHold (services surface; fase 2, item 2 — pausa como comando).',
	},
	reads: {
		thread:
			"Artefatos via túnel (fase 6): artifactRoots joins threads → workspace_workspaces to find the realpath of the artifact's OWN thread's workspace — the containment root a signed link may serve from. Read-only; one row per artifact judged.",
		workspace:
			'Same join (fase 6): workspace_workspaces.path is the root a signed artifact link is contained in. The workspace context has no repository read by thread id, and the judgement is a single join, so it stays a table read.',
	},
} satisfies ContextDecl
