import "./_base.tsp";

namespace TemplateContracts;

@doc("BC6 Terminal -> BC4 Thread & Routing. An agent stopped and needs the human; flips the thread to NEEDS_ATTENTION, lights the dock badge and the Home callout. Renamed from integration.issue.stop_raised in B4: the Stop is a child of the THREAD aggregate, and a contract is named after its owner.")
model ThreadStopRaisedEvent extends IntegrationEvent {
  name: "integration.thread.stop_raised";
  stopId: string;

  @doc("OPTIONAL since B4 (aggregate-boundaries spec, decision 4). A thread-level stop — the orchestrator asking for approval before any issue exists — has none, and while this key was required that case was unreachable no matter what the aggregate allowed.")
  issueId?: string;

  threadId: string;
  kind: StopKind;

  @doc("The human-readable reason the agent gave. ADDITIVE field (GOAL-agent-abstraction Fase 6, §4.4 item (i)): without it the text of `RaiseStop(kind, detail)` and the question of `AskOperator(question)` die at the bridge and the Needs-you card is born empty. Empty string when the fact carries no text — required rather than optional so no producer can omit it silently.")
  detail: string;

  @doc("ADDITIVE (fase 3, item 1): the issue's ask — question, options, declared effects, default (a question's), addressee. Present only on the asks (DECISION_REQUESTED / QUESTION_ASKED); transport stops carry none. Typed `unknown` ON PURPOSE: the wire codegen carries scalars, enums and arrays, never nested shapes (the same rule the union slots follow), so the shape is owned by the TS core — `StopAskSchema` in `@shared/objects` — and the consumer parses it there. Producer and consumer are both the TS core; the Go side only carries it.")
  ask?: unknown;

  @doc("ADDITIVE (0.13.6, perguntas com recomendada): how long a QUESTION_ASKED waits for an answer, in minutes (15..2880), counted from the moment its message is accepted by the gateway — absent ⇒ the default (2 h). Only a question carries one; a decision waits without a deadline. A scalar beside the ask rather than inside it, so `StopAsk` keeps main's frozen shape.")
  deadlineMinutes?: int32;
}
