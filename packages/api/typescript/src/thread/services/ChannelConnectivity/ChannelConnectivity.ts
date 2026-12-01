/**
 * BC1 → BC4 read seam: is a channel currently CONNECTED? AttachThread + SendDirectMessage gate on
 * it. Reads the Go-owned `gateway.channels` read-model table directly (a table read, not a
 * cross-context write-model import — the gateway is a separate Go process/context).
 */
export abstract class ChannelConnectivity {
	abstract isConnected(channelId: string): Promise<boolean>
	abstract anyConnected(ownerId: string): Promise<boolean>
	/**
	 * Since when the channel is CONNECTED, as the gateway last wrote its row — nothing when it is not connected.
	 * An upper bound on "listening since": any other write to the row only moves it LATER, which only makes a
	 * caller that waits on it wait longer, never shorter.
	 */
	abstract connectedSince(channelId: string): Promise<Date | undefined>
}
