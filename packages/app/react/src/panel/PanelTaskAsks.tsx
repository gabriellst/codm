import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
	AskAnswerKindEnum,
	IssueTimelineItemKindEnum,
	StopKindEnum,
	useGetPanelIssue,
	type GetPanelIssueQueryResponse,
} from '@codm/client-typescript/typescript-cloud'
import { AskCard, AskCardOption } from '@codm/app-ui/ask-card'
import { sectionLabelBare } from '@codm/app-ui/surfaces'
import { AskTextAnswer } from '@/components/task/TaskAskCard'
import { isAskLocked, useTaskSurface } from '@/components/task/TaskSurface'
import { useLocale } from '@/hooks/useLocale'
import { formatRelativeTime, formatTimeOfDay } from '@/lib/format'
import { cn } from '@/lib/utils'
import { usePanelToken } from './panelToken'

type PanelIssue = GetPanelIssueQueryResponse
type PanelAsk = NonNullable<PanelIssue['openStops'][number]['ask']>
type AskOf<K extends PanelAsk['kind']> = Extract<PanelAsk, { kind: K }>
type Reply = PanelAsk['reply']
type ReplyOf<K extends Reply['kind']> = Extract<Reply, { kind: K }>
type OptionItem = ReplyOf<typeof AskAnswerKindEnum.OPTION>['options'][number]

/** One open ask as the block shows it: the ask, its stop, when it was raised (the timeline's STOP_RAISED). */
interface OpenAsk {
	stopId: string
	ask: PanelAsk
	raisedAt?: string
}

/** The letter people read and quote for an option — by position (A, B, C…), whatever the option's id. */
const letterOf = (index: number) => String.fromCharCode(65 + index)

/**
 * "ESPERANDO RESPOSTA (n)" (N11) — every open question of the task, pinned at the top of its conversation: one
 * dark card per ask with its options as rows (the recommended one ⭐ filled), ALWAYS a free-text "Outro" row, and
 * what happens if nobody answers. Absent when the task waits for nobody. Answers go through the panel's surface
 * port (`ANSWER_ASK`); whoever has not identified sees the cards locked (the steer area offers "Identificar-me").
 */
export function PanelTaskAsks({ issueId, className, ...props }: ComponentProps<'section'> & { issueId: string }) {
	const { t } = useTranslation()
	const token = usePanelToken()
	const { data } = useGetPanelIssue(token, issueId)
	const asks = openAsksOf(data)
	if (asks.length === 0) return null
	// The number is how people tell two questions apart (`1A`, `2B`) — meaningless, and hidden, with only one.
	const numbered = asks.length > 1
	return (
		<section data-testid="panel-asks" className={cn('flex flex-col gap-3', className)} {...props}>
			<header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
				<h2 className={sectionLabelBare}>{t('panel.asks.title', { count: asks.length })}</h2>
				<p className="text-xs text-muted-foreground">{t('panel.asks.hint')}</p>
			</header>
			<ol aria-label={t('panel.asks.list')} className="flex flex-col gap-3">
				{asks.map(open => (
					<li key={open.stopId} className="flex min-w-0 flex-col">
						<PanelAskCard open={open} numbered={numbered} />
					</li>
				))}
			</ol>
		</section>
	)
}

/** The issue's open asks, in the order the daemon reported them, each with when it was raised. */
function openAsksOf(issue: PanelIssue | undefined): OpenAsk[] {
	if (!issue) return []
	const raised = new Map<string, string>()
	for (const item of issue.timeline) if (item.kind === IssueTimelineItemKindEnum.STOP_RAISED) raised.set(item.stopId, item.at)
	return issue.openStops.flatMap(stop => (stop.ask ? [{ stopId: stop.stopId, ask: stop.ask, raisedAt: raised.get(stop.stopId) }] : []))
}

/** What the header says the ask is — a question goes on with its recommendation; a decision waits for someone. */
const KIND = {
	[StopKindEnum.QUESTION_ASKED]: 'panel.asks.kind.question',
	[StopKindEnum.DECISION_REQUESTED]: 'panel.asks.kind.blocked',
} as const satisfies Record<PanelAsk['kind'], string>

/** What happens if nobody answers, by kind (CMP-P18). */
const NOTE: { [K in PanelAsk['kind']]: (props: { ask: AskOf<K> }) => ReactNode } = {
	[StopKindEnum.QUESTION_ASKED]: ({ ask }) => <QuestionNote ask={ask} />,
	[StopKindEnum.DECISION_REQUESTED]: ({ ask }) => <BlockedNote ask={ask} />,
}

/** The options as rows — a reply in free text has none; the "Outro" row is always there below (Non-Negotiable 3). */
const OPTIONS: { [K in Reply['kind']]: (props: { reply: ReplyOf<K>; ask: PanelAsk; stopId: string; locked: boolean }) => ReactNode } = {
	[AskAnswerKindEnum.OPTION]: props => <OptionRows {...props} />,
	[AskAnswerKindEnum.TEXT]: () => null,
}

/** One open ask on the dark card: number and kind, its age, the question, the options, "Outro", and the note. */
function PanelAskCard({
	open,
	numbered,
	className,
	...props
}: Omit<ComponentProps<typeof AskCard>, 'code' | 'kind' | 'age' | 'question' | 'note' | 'locked'> & { open: OpenAsk; numbered: boolean }) {
	const { t } = useTranslation()
	const locale = useLocale()
	const surface = useTaskSurface()
	const { ask, stopId, raisedAt } = open
	const locked = isAskLocked(surface, ask)
	// TS cannot correlate a map entry with `ask`/`reply` across a union; each map's own type keeps every renderer honest.
	const Note = NOTE[ask.kind] as (props: { ask: PanelAsk }) => ReactNode
	const Options = OPTIONS[ask.reply.kind] as (props: { reply: Reply; ask: PanelAsk; stopId: string; locked: boolean }) => ReactNode
	return (
		<AskCard
			data-testid="task-ask"
			data-stop-id={stopId}
			code={numbered && ask.number !== undefined ? t('panel.asks.number', { n: ask.number }) : undefined}
			kind={t(KIND[ask.kind])}
			age={
				raisedAt ? (
					<time dateTime={raisedAt} title={formatTimeOfDay(raisedAt, locale)}>
						{formatRelativeTime(raisedAt, locale)}
					</time>
				) : undefined
			}
			question={ask.question}
			note={<Note ask={ask} />}
			locked={locked}
			className={cn('w-full', className)}
			{...props}
		>
			<Options reply={ask.reply} ask={ask} stopId={stopId} locked={locked} />
			<AskTextAnswer stopId={stopId} locked={locked} placeholder={t('panel.asks.other')} className="w-full" />
		</AskCard>
	)
}

/** The options as full-width rows: `A) label`, the recommended one filled and marked ⭐, the others outlined. */
function OptionRows({
	reply,
	ask,
	stopId,
	locked,
}: {
	reply: ReplyOf<typeof AskAnswerKindEnum.OPTION>
	ask: PanelAsk
	stopId: string
	locked: boolean
}) {
	const recommended = recommendedOf(ask)
	return reply.options.map((option, index) => (
		<OptionRow
			key={option.id}
			option={option}
			letter={letterOf(index)}
			recommended={option.id === recommended}
			stopId={stopId}
			locked={locked}
		/>
	))
}

function OptionRow({
	option,
	letter,
	recommended,
	stopId,
	locked,
	className,
	...props
}: Omit<ComponentProps<typeof AskCardOption>, 'variant' | 'onClick'> & {
	option: OptionItem
	letter: string
	recommended: boolean
	stopId: string
	locked: boolean
}) {
	const { t } = useTranslation()
	const surface = useTaskSurface()
	return (
		<AskCardOption
			data-option-id={option.id}
			data-recommended={recommended || undefined}
			variant={recommended ? 'primary' : 'outline'}
			disabled={locked || surface.pending}
			onClick={() => surface.answerAsk(stopId, { kind: AskAnswerKindEnum.OPTION, optionId: option.id })}
			// Rows, not chips: a label runs to 200 characters, so it wraps instead of overflowing the card.
			className={cn('h-auto min-h-9 w-full justify-between whitespace-normal py-2 text-left', className)}
			{...props}
		>
			<span className="min-w-0">{t('panel.asks.option', { letter, label: option.label })}</span>
			{recommended && <span className="shrink-0 text-xs">{t('panel.asks.recommended')}</span>}
		</AskCardOption>
	)
}

/** The ⭐ option — only a question has one, and only when its default is an option. */
function recommendedOf(ask: PanelAsk): string | undefined {
	return ask.kind === StopKindEnum.QUESTION_ASKED ? ask.defaultOptionId : undefined
}

/** With a recommendation: when, and with what, the task goes on by itself. */
function QuestionNote({ ask }: { ask: AskOf<typeof StopKindEnum.QUESTION_ASKED> }) {
	const { t } = useTranslation()
	const locale = useLocale()
	const index = ask.reply.kind === AskAnswerKindEnum.OPTION ? ask.reply.options.findIndex(option => option.id === ask.defaultOptionId) : -1
	const choice =
		index >= 0 ? t('panel.asks.choiceOption', { letter: letterOf(index) }) : t('panel.asks.choiceText', { label: ask.defaultLabel })
	return ask.dueAt
		? t('panel.asks.goesOnAt', { time: formatTimeOfDay(ask.dueAt, locale), choice })
		: t('panel.asks.goesOnAfterDelivery', { choice })
}

/** Without a recommendation: the task stays put until someone answers (and, if so, only someone who may release). */
function BlockedNote({ ask }: { ask: AskOf<typeof StopKindEnum.DECISION_REQUESTED> }) {
	const { t } = useTranslation()
	return (
		<>
			{ask.releaseRequired && `${t('session.ask.releaseRequired')} `}
			{t('panel.asks.blocked')}
		</>
	)
}
