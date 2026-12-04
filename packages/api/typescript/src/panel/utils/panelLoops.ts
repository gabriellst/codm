import type Z from 'zod'
import { PanelLoopSchema } from '@shared/schemas'

/**
 * A group's loops, read from the jsonb column the roster push wrote (N9). The column carries JSON whose shape the
 * TS core owns (`PanelLoopSchema`); a row that no longer parses (a shape from another version) is DROPPED — the
 * strip loses one card, the board never fails — and handed to `onDropped` so the read can say so.
 */
export function parsePanelLoops(
	rows: readonly unknown[],
	onDropped: (index: number, issues: readonly Z.core.$ZodIssue[]) => void,
): Z.output<typeof PanelLoopSchema>[] {
	return rows.flatMap((row, index) => {
		const parsed = PanelLoopSchema.safeParse(row)
		if (parsed.success) return [parsed.data]
		onDropped(index, parsed.error.issues)
		return []
	})
}
