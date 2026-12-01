import { StopKind } from '@codm/contracts-typescript/wire/enums'

/**
 * Quais stops viram mensagem no canal — e o critério NÃO é a gravidade, é a VOZ.
 *
 * Notifica quando o orquestrador não conseguiria ter contado: `SERVER_ERROR` (o turno morreu),
 * `AUTH_REQUIRED` (o CLI pede login e a sessão não anda), `BLOCKED_BY_CLASSIFICATION` (a resposta do
 * agente foi barrada, então o operador não ouviu nada) e `PERMISSION_DENIED` (o filtro de permissões
 * barrou uma ação; o turno termina parado e o pedido de aprovação só chega ao celular por aqui).
 *
 * Não notifica quando houve fala: `HUMAN_REQUESTED` e `APPROVAL_NEEDED` nascem de um turno que rodou e
 * disse alguma coisa — `RecordStopFromExecution` inclusive usa o texto do agente COMO título nesses
 * casos. Uma notificação mecânica ali duplicaria a mensagem que o operador já recebeu.
 *
 * É uma TABELA e não uma cadeia de `if` pela mesma razão que `RESOLUTIONS_BY_KIND` ao lado: um membro
 * novo em `StopKind` quebra a compilação até alguém declarar se ele fala. Um `if` deixaria o kind novo
 * silencioso por omissão, que é o defeito que esta frente existe para corrigir.
 */
export const NOTIFIES_ON_CHANNEL: Record<StopKind, boolean> = {
	[StopKind.SERVER_ERROR]: true,
	[StopKind.AUTH_REQUIRED]: true,
	[StopKind.BLOCKED_BY_CLASSIFICATION]: true,
	[StopKind.PERMISSION_DENIED]: true,
	[StopKind.HUMAN_REQUESTED]: false,
	[StopKind.APPROVAL_NEEDED]: false,
	// 0.13.6 — perguntas com recomendada: a pergunta com alternativas FALA, no formato dela
	// (`THREAD_MESSAGES.askChannelMessage`): o turno que a fez não disse as alternativas a ninguém, e é a
	// mensagem citável que as respostas do grupo apontam (`ask_entry_id`).
	[StopKind.DECISION_REQUESTED]: true,
	[StopKind.QUESTION_ASKED]: true,
	// STALLED (main, fase 3): a tarefa parou sem dizer nada — ninguém teria contado. Nesta linha nada o levanta
	// ainda (o reconciliador grava HUMAN_REQUESTED), mas a tabela decide por ele como decide pelos outros.
	[StopKind.STALLED]: true,
}
