import { injectable } from 'tsyringe-neo'
import { ConsumedMessageRepository, type ConsumeInput } from './ConsumedMessageRepository'

@injectable()
export class MockConsumedMessageRepository extends ConsumedMessageRepository {
	private seen = new Set<string>()
	private links = new Map<string, { threadId: string; entryId: string }>()
	private claimedAt = new Map<string, Date>()

	private key(channelId: string, platformMessageId: string): string {
		return `${channelId}:${platformMessageId}`
	}

	async claim(input: ConsumeInput): Promise<boolean> {
		const k = this.key(input.channelId, input.platformMessageId)
		if (this.seen.has(k)) return false
		this.seen.add(k)
		this.claimedAt.set(k, new Date())
		return true
	}

	async linkEntry(input: { channelId: string; platformMessageId: string; threadId: string; entryId: string }): Promise<void> {
		this.links.set(this.key(input.channelId, input.platformMessageId), { threadId: input.threadId, entryId: input.entryId })
	}

	async findEntry(channelId: string, platformMessageId: string): Promise<{ threadId: string; entryId: string } | undefined> {
		return this.links.get(this.key(channelId, platformMessageId))
	}

	async findPlatformId(entryId: string): Promise<string | undefined> {
		for (const [key, link] of this.links) {
			if (link.entryId === entryId) return key.slice(key.indexOf(':') + 1)
		}
		return undefined
	}

	async deliveredAt(entryId: string): Promise<Date | undefined> {
		const claimed = [...this.links]
			.filter(([, link]) => link.entryId === entryId)
			.map(([key]) => this.claimedAt.get(key))
			.filter((at): at is Date => at !== undefined)
		return claimed.reduce<Date | undefined>((first, at) => (!first || at < first ? at : first), undefined)
	}

	async has(channelId: string, platformMessageId: string): Promise<boolean> {
		return this.seen.has(this.key(channelId, platformMessageId))
	}
}
