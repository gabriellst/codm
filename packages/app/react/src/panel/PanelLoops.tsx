import { useId, useMemo, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { useGetPanelBoard } from '@codm/client-typescript/typescript-cloud'
import { Card } from '@codm/app-ui/card'
import { StatusPill } from '@codm/app-ui/status-pill'
import { useLocale } from '@/hooks/useLocale'
import { cn } from '@/lib/utils'
import { loopCadence, loopWhen, sortLoops, type PanelLoop } from './panelLoopText'
import { usePanelToken } from './panelToken'

/**
 * N9 — the group's loops, between the board's header and its columns (`.specs/2026-12-04-loops-no-painel-design.md`):
 * "Loops ativos (n) · k pausados", then one card per loop — title, Ativo/Pausado, the cadence and the next run, the
 * last run. Active first, then by next run. Nothing when the group has no loops. Wide, the cards run in one row that
 * scrolls sideways; on a phone they stack in a short list that scrolls, so the kanban keeps its room.
 */
export function PanelLoops({ className, ...props }: ComponentProps<'section'>) {
	const { t } = useTranslation()
	const titleId = useId()
	const token = usePanelToken()
	const { data: board } = useGetPanelBoard(token)
	const loops = useMemo(() => sortLoops(board?.loops ?? []), [board])
	if (loops.length === 0) return null
	const active = loops.filter(loop => loop.enabled).length
	const paused = loops.length - active
	return (
		<section aria-labelledby={titleId} data-testid="panel-loops" className={cn('flex shrink-0 flex-col gap-2', className)} {...props}>
			<h2 id={titleId} className="text-sm font-bold text-foreground">
				{t('panel.loops.title', { count: active })}
				{paused > 0 && <span className="font-normal text-muted-foreground"> {t('panel.loops.paused', { count: paused })}</span>}
			</h2>
			<ul className="-mx-4 flex max-h-56 flex-col gap-2 overflow-y-auto px-4 md:mx-0 md:max-h-none md:flex-row md:overflow-x-auto md:overflow-y-visible md:px-0 md:pb-1">
				{loops.map(loop => (
					<li key={loop.loopId} className="md:w-72 md:shrink-0">
						<PanelLoopCard loop={loop} />
					</li>
				))}
			</ul>
		</section>
	)
}

/** One loop: its title and state, then what the loop does and when — a paused one says how to bring it back. */
function PanelLoopCard({ loop, className, ...props }: ComponentProps<typeof Card> & { loop: PanelLoop }) {
	const { t } = useTranslation()
	const locale = useLocale()
	const now = new Date()
	const cadence = loopCadence(loop.schedule, t, locale)
	const schedule =
		loop.enabled && loop.nextRunAt ? t('panel.loops.next', { cadence, when: loopWhen(loop.nextRunAt, t, locale, now) }) : cadence
	return (
		<Card size="sm" data-testid="panel-loop" data-enabled={loop.enabled} className={cn('h-full gap-1 px-3 py-2.5', className)} {...props}>
			<div className="flex min-w-0 items-center justify-between gap-2">
				<span className="truncate text-sm font-semibold text-foreground" title={loop.title}>
					{loop.title}
				</span>
				<StatusPill tone={loop.enabled ? 'working' : 'waiting'}>
					{loop.enabled ? t('panel.loops.active') : t('panel.loops.pausedPill')}
				</StatusPill>
			</div>
			<p className="truncate text-xs text-muted-foreground">{schedule}</p>
			{!loop.enabled && <p className="text-xs text-muted-foreground">{t('panel.loops.pausedHint')}</p>}
			{loop.lastFiredAt && (
				<p className="truncate text-xs text-caption-foreground">
					{t('panel.loops.last', { when: loopWhen(loop.lastFiredAt, t, locale, now) })}
				</p>
			)}
		</Card>
	)
}
