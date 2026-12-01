/**
 * Os JOBS repetíveis deste contexto — barril mecânico. Cadência no próprio job (`static repeat`).
 *
 * A varredura de loops (C25) é um JOB e não um `setInterval` pela razão que a feature inteira
 * existe: o alarme tem de sobreviver ao daemon ser fechado, e o shell de desktop o fecha toda vez
 * que o operador sai.
 */
export { FireDueLoops } from './usecases/FireDueLoops'
// Fase 2, item 6a — o roster do painel da nuvem sai e os códigos de identificação chegam (a cada 15 s).
export { PublishPanelRoster } from './usecases/PublishPanelRoster'
// 0.13.6 (perguntas com recomendada, fatia A2) — o prazo de uma pergunta aplica a recomendada (a cada 60 s) e
// uma pergunta sem recomendada (🔒) é lembrada no grupo a cada 4 h (varredura a cada 5 min).
export { ApplyDueQuestionDefaults } from './usecases/ApplyDueQuestionDefaults'
export { RemindBlockedDecisions } from './usecases/RemindBlockedDecisions'
