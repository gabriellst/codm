import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { useForm } from '@tanstack/react-form'
import {
	AnswerStopMutationRequestKindEnum,
	AnswerStopMutationRequestKindEnum2,
	AskKindEnum,
	answerStopMutationRequestSchema,
	getHomeDashboardQueryKey,
	getNeedsYouPanelQueryKey,
	getSessionChatQueryKey,
	useAnswerStop,
	useGetNeedsYouPanel,
	useResolveStop,
} from '@codm/client-typescript/typescript'
import type { AnswerStopMutationRequest, GetNeedsYouPanelQueryResponse } from '@codm/client-typescript/typescript'
import { Button } from '@codm/app-ui/button'
import { Badge } from '@codm/app-ui/badge'
import { Input } from '@codm/app-ui/input'
import { alertActionButton, alertSurface } from '@codm/app-ui/surfaces'
import { enumLabel } from '@/lib'
import { cn } from '@/lib/utils'
import { resolutionIsPrimary } from '@/components/console/glyphs'

type Stop = GetNeedsYouPanelQueryResponse['stops'][number]
type Ask = NonNullable<Stop['ask']>

/**
 * Active stops on a thread with per-kind resolution actions (T14). Renders nothing when clear.
 *
 * D2 — this used to be a plain white `Card` with a `border-warning/50` hairline: a different visual
 * language than the dashboard's "precisa de você" callout (black surface, success-bright dot/CTA),
 * even though both panels mean the exact same thing on the same design. The reference's in-thread
 * version of this panel (embedded above the transcript) IS that same black+green surface, just
 * holding a LIST of stops instead of one summary — so this shares `alertSurface`/`alertActionButton`
 * from `components/ui/surfaces.ts` with the dashboard's `NeedsYouCallout` instead of re-deriving its
 * own palette. Same composition, two data shapes.
 */
export function NeedsYouPanel({ threadId, className }: { threadId: string } & Pick<ComponentProps<'div'>, 'className'>) {
	const { t } = useTranslation()
	const { data } = useGetNeedsYouPanel(threadId)

	// The subscription lives in `useThreadRealtime`, mounted once by the `$threadId` layout: both
	// `integration.thread.stop_raised` (this panel fills) and `integration.thread.stop_resolved` (this
	// panel clears) invalidate `getNeedsYouPanelQueryKey` directly off the raw wire fact (B5) — no
	// enriched `browser.*` frame, no server-side status recompute standing in for either direction.
	const stops = data?.stops ?? []
	if (stops.length === 0) return null

	return (
		<div className={cn('mb-4 overflow-hidden rounded-asymmetric-xl', alertSurface, className)}>
			<div className="flex items-center justify-between border-b border-background/10 px-5 py-3">
				<span className="inline-flex items-center gap-2 font-semibold">
					{t('session.needsYou')} <span className="text-sm font-normal text-background/60">{stops.length}</span>
				</span>
				<span className="text-sm text-background/60">{t('session.agentStopped')}</span>
			</div>
			<div className="flex flex-col divide-y divide-background/10">
				{/* A task's QUESTION (0.13.6) is answered with its options or "Outro"; every other stop keeps its bare
				    resolution buttons. */}
				{stops.map(stop =>
					stop.ask ? (
						<AskRow key={stop.stopId} threadId={threadId} stop={stop} ask={stop.ask} />
					) : (
						<StopRow key={stop.stopId} threadId={threadId} stop={stop} />
					),
				)}
			</div>
		</div>
	)
}

function StopRow({ threadId, stop, className, ...props }: ComponentProps<'div'> & { threadId: string; stop: Stop }) {
	const queryClient = useQueryClient()
	// onSuccess lives on the MUTATION (hook options), not on `mutate()`'s second argument — the
	// latter is owned by the React Query observer and is dropped if this row unmounts before the
	// response lands (e.g. the operator navigates to another thread mid-request); the former
	// survives (component bp-30).
	const resolve = useResolveStop({
		mutation: {
			onSuccess: () => {
				queryClient.invalidateQueries({ queryKey: getNeedsYouPanelQueryKey(threadId) })
				queryClient.invalidateQueries({ queryKey: getSessionChatQueryKey(threadId) })
				queryClient.invalidateQueries({ queryKey: getHomeDashboardQueryKey() })
			},
		},
	})

	const onResolve = (resolution: Stop['availableResolutions'][number]) => {
		resolve.mutate({ stopId: stop.stopId, data: { resolution } })
	}

	return (
		<div className={cn('flex flex-wrap items-center gap-3 px-5 py-3', className)} {...props}>
			{/* D2 — the reference's stop-kind chip on this dark surface is an OUTLINE in success-bright
			    (border+text, transparent fill), not the plain neutral outline `Badge` renders by default. */}
			<Badge variant="outline" className="shrink-0 border-success-bright bg-transparent text-success-bright">
				{enumLabel('StopKind', stop.kind)}
			</Badge>
			<div className="flex min-w-0 flex-1 flex-col gap-1.5">
				<span className="font-medium">{stop.title}</span>
				<span className="truncate text-sm text-background/60">{stop.detail}</span>
			</div>
			<span className="shrink-0 text-xs text-background/60">{stop.raisedAt}</span>
			<div className="flex shrink-0 gap-2">
				{stop.availableResolutions.map(resolution => (
					<Button
						key={resolution}
						size="sm"
						variant={resolutionIsPrimary[resolution] ? 'default' : 'outline'}
						disabled={resolve.isPending}
						onClick={() => onResolve(resolution)}
						className={
							resolutionIsPrimary[resolution]
								? alertActionButton
								: // D2 — DERIVED, not measured (the reference's secondary "Negar" action on this
									// panel idles at a dim olive-green border/text with no
									// equivalent token in the system; approximated from --background opacity, the
									// same derivation pattern this surface already uses elsewhere (`text-background/60`
									// above). Hovers to the same success-bright the primary action fills, never a
									// generic `hover:border-primary` — that reads as the wrong green against black.
									'border-background/20 bg-transparent text-background/70 hover:border-success-bright hover:bg-transparent hover:text-success-bright active:bg-transparent'
						}
					>
						{enumLabel('StopResolution', resolution)}
					</Button>
				))}
			</div>
		</div>
	)
}

/** "Outro" starts empty — the TEXT member of the SDK's answer union. */
const OTHER_DEFAULT: AnswerStopMutationRequest = { kind: AnswerStopMutationRequestKindEnum2.TEXT, text: '' }

/** The secondary action on this dark surface — the same derivation `StopRow` documents for "Negar". */
const secondaryAction =
	'border-background/20 bg-transparent text-background/70 hover:border-success-bright hover:bg-transparent hover:text-success-bright active:bg-transparent'

/**
 * A task's QUESTION (0.13.6, "perguntas com recomendada e Outro") — the question, one button per option (⭐ on
 * the recommended one) and the "Outro" box, which is always there. Every answer goes through
 * `POST /stops/:stopId/answer` (`useAnswerStop`), the same door the group and the cloud panel answer through:
 * the first answer wins, and the task resumes with it.
 */
function AskRow({ threadId, stop, ask, className, ...props }: ComponentProps<'div'> & { threadId: string; stop: Stop; ask: Ask }) {
	const { t, i18n } = useTranslation()
	const queryClient = useQueryClient()
	const answer = useAnswerStop({
		mutation: {
			onSuccess: () => {
				queryClient.invalidateQueries({ queryKey: getNeedsYouPanelQueryKey(threadId) })
				queryClient.invalidateQueries({ queryKey: getSessionChatQueryKey(threadId) })
				queryClient.invalidateQueries({ queryKey: getHomeDashboardQueryKey() })
			},
		},
	})

	const options = 'options' in ask.reply ? ask.reply.options : []
	const recommended = 'defaultOptionId' in ask ? ask.defaultOptionId : undefined
	const dueAt = 'dueAt' in ask ? ask.dueAt : undefined
	// 🔒 without a recommendation; with one, the deadline — once the group has the question (its clock starts there).
	const note =
		ask.kind === AskKindEnum.DECISION_REQUESTED
			? t('session.ask.blocked')
			: dueAt &&
				t('session.ask.deadline', {
					time: new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' }).format(new Date(dueAt)),
				})
	const send = (data: AnswerStopMutationRequest) => answer.mutate({ stopId: stop.stopId, data })
	// "Outro" is a form over the SDK's own request schema — the TEXT member of the answer union, never a parallel
	// rule of what a text answer is. Validated on mount too, so Send starts disabled.
	const form = useForm({
		defaultValues: OTHER_DEFAULT,
		validators: { onMount: answerStopMutationRequestSchema, onChange: answerStopMutationRequestSchema },
		onSubmit: ({ value }) => send(value),
	})

	return (
		<div className={cn('flex flex-col gap-3 px-5 py-3', className)} {...props}>
			<div className="flex flex-wrap items-center gap-3">
				<Badge variant="outline" className="shrink-0 border-success-bright bg-transparent text-success-bright">
					{enumLabel('StopKind', stop.kind)}
				</Badge>
				{stop.issueKey && (
					<span className="text-sm text-background/60">
						{stop.issueKey}
						{ask.number !== undefined && ` · ${ask.number}`}
					</span>
				)}
			</div>
			<span className="font-medium whitespace-pre-line">{ask.question}</span>
			{options.length > 0 && (
				<div className="flex flex-wrap gap-2">
					{options.map(option => (
						<Button
							key={option.id}
							size="sm"
							variant={option.id === recommended ? 'default' : 'outline'}
							disabled={answer.isPending}
							onClick={() => send({ kind: AnswerStopMutationRequestKindEnum.OPTION, optionId: option.id })}
							className={option.id === recommended ? alertActionButton : secondaryAction}
						>
							{option.id}) {option.label}
							{option.id === recommended && <span title={t('session.ask.recommended')}> ⭐</span>}
						</Button>
					))}
				</div>
			)}
			{note && <span className="text-xs text-background/60">{note}</span>}
			<form
				noValidate
				className="flex gap-2"
				onSubmit={event => {
					event.preventDefault()
					event.stopPropagation()
					form.handleSubmit()
				}}
			>
				<form.Field name="text">
					{field => (
						<Input
							id={`${stop.stopId}-other`}
							value={field.state.value}
							onBlur={field.handleBlur}
							onChange={event => field.handleChange(event.target.value)}
							placeholder={t('session.ask.otherPlaceholder')}
							aria-label={t('session.ask.other')}
							className="border-background/20 bg-transparent text-background placeholder:text-background/40"
						/>
					)}
				</form.Field>
				<form.Subscribe selector={state => state.canSubmit}>
					{canSubmit => (
						<Button type="submit" size="sm" variant="outline" disabled={!canSubmit || answer.isPending} className={secondaryAction}>
							{t('session.ask.send')}
						</Button>
					)}
				</form.Subscribe>
			</form>
		</div>
	)
}
