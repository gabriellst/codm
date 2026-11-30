# Artefatos das tarefas no painel da nuvem, via túnel — design

Data: 2026-11-30 · Linhas: desktop = tag `v0.13.3` (→ 0.13.4) · nuvem = `origin/main` (Railway)

## 1. Decisão (dono)

Os arquivos dos artefatos (IMAGE/VIDEO/AUDIO/FILE) ficam no disco do VPS e são servidos por um **listener
separado do daemon**, preso em `127.0.0.1`, que expõe só `GET|HEAD /a/:artifactId?exp=&sig=`. Esse listener é
publicado por um **Cloudflare Quick Tunnel** (`https://<aleatório>.trycloudflare.com`, muda a cada restart do
cloudflared). Os links são **assinados com HMAC e valem no máximo 24 h**, e são re-assinados no sync do painel.
LINK não passa pelo proxy: o painel recebe o próprio `ref` (http/https). Depois, um subdomínio fixo pode
substituir o quick tunnel **só com configuração** (`CODM_ARTIFACT_ORIGIN=fixed` + `CODM_ARTIFACT_PUBLIC_URL`
no daemon, e a origem em `CODM_PANEL_ARTIFACT_ORIGINS` na nuvem), sem mudar código.

## 2. O que existe hoje (achados, com ref)

- **Shape do item ARTIFACT** (igual nas duas refs): `{ kind: ARTIFACT, id, at, artifactId: uuid, artifactKind, name }`.
  Fica em `packages/api/typescript/src/shared/schemas/IssueTimelineItemSchema.ts` (v0.13.3:61-68, main:119-126).
  Não leva `ref`, `path` nem URL. É código compartilhado e **difere entre as refs**: main só acrescentou campos
  opcionais e kinds novos, nada que o 0.13.3 envie fica inválido.
- **Montagem e envio**: `assembleIssueTimeline` (v0.13.3 `issue/utils/issueTimeline.ts:44,105-114`) é compartilhada
  com o console (`ui/usecases/GetIssueTimeline.ts:36`). `PublishPanelSnapshot` (v0.13.3 `issue/usecases/PublishPanelSnapshot.ts`)
  roda a cada 15 s. Ele manda só as issues cujo **fingerprint sha1 do card, incluindo a timeline,** mudou (:94-95),
  no máximo 500 por sync (:25,97). Issues arquivadas deixam de ser enviadas 48 h depois (:21,66).
  `CloudPanelPublisher` usa o cliente Kubb `typescript-cloud`, que **não valida o body** (só tipa:
  `client/syncPanel.ts`, `requestData = data`).
- **Nuvem, escrita**: `PUT /panel/sync` (main `panel/controllers/SyncPanel.ts`) → `Handler.validatedRequest`
  (`core/src/types/Handler.ts:107-110,129-136`: `execute` passa ao `handle` o `result.data` do `safeParse`) → `SyncPanel` (main `panel/usecases/SyncPanel.ts:25,98`)
  grava `timeline: issue.timeline` **já parseada** (jsonb, `PgPanelStore.ts:53`).
- **Nuvem, leitura**: `GetPanelIssue` re-parseia a timeline guardada (main `GetPanelIssue.ts:61,76`). Se a linha
  não parseia, a timeline vem vazia. `GetPanelBoard` só conta os ARTIFACT (`GetPanelBoard.ts:92`).
- **Q1, compatibilidade**: o `z` do core é o Zod v4 puro (`core/src/utils/schema/index.ts`), e `z.object` usa
  *strip*. Um campo extra no ARTIFACT vindo de um daemon novo **é removido em silêncio pela nuvem atual**: não dá
  400, mas também não é guardado. Para funcionar, o campo tem de estar no schema da main, que vale para escrita e
  leitura. Campo opcional, então os daemons 0.13.3 continuam válidos. **Cuidado**: se o daemon mandar um valor que
  o schema novo **rejeita**, por exemplo uma URL `javascript:`, o sync inteiro dá `VALIDATION_ERROR` e o painel
  congela. Por isso o daemon valida cada `access` com o **mesmo** schema antes de anexar.
- **Painel**: `PanelTask.tsx:320-357` (main) renderiza `ArtifactTile` só com nome e tipo, sem `render` nem `thumb`,
  com a nota `panel.task.artifactsNote` ("sem preview na nuvem"). O chip da conversa (`components/task/TaskConversation.tsx:137-150`)
  só abre se a porta `TaskSurface.openArtifact` existir, e o `PanelTaskSurface` não a fornece. O `ArtifactTile`
  (`app-ui/src/components/artifact-tile.tsx:34-47`) **já aceita** `thumb` e `render` (`<a>`).
- **A CSP do painel bloqueia mídia externa**: `PANEL_CSP` (main `panel/controllers/PanelPage.ts:14-25`) é
  `default-src 'self'; img-src 'self' data:`, sem `media-src`. Um `<a target=_blank>` funciona sem mudança.
  `<img>` e `<video>` do túnel exigem ampliar a CSP. O teste `PanelPage.test.ts:42` fixa a string exata. O
  `Referrer-Policy: no-referrer` já impede que o token do painel vaze para o túnel.
- **Tabela** `artifact_artifacts` (v0.13.3 `contracts/src/db/sqlite/artifact.ts`): id, owner_id, thread_id, issue_id?,
  kind ∈ {IMAGE, AUDIO, VIDEO, FILE, LINK} (migração 0013), name, ref, meta, recorded_at. **O `ref` é qualquer string
  até 2048** que o agente escreveu via MCP (`RecordArtifact.ts:18`). Não há contenção de raiz: hoje é só local, e o
  túnel tornaria isso público.
- **Já existe um servidor de bytes**: `GetArtifactContent` (use case e controller, v0.13.3). Resolve o path pela
  linha, devolve 404 uniforme, trata LINK como não-previewable, tem `parseRange` (bytes=a-b, 206/416) e
  `webStreamOf` com backpressure. Isso é reaproveitado.
- **Ciclo de vida**: contexto com `src/<ctx>/lifecycle.ts` (`start`/`shutdown`), coletado por `bun contexts:sync`
  (ex.: `agent/lifecycle.ts`). `BoundedContext.startAll` **aborta o boot** se um `start` lançar erro
  (`core/src/types/BoundedContext.ts:161-168`).
- **Segredo em arquivo**: `FilePanelMemberKey` (32 bytes, `<dataDir>/panel-member.key`, 0600) é o molde.
- **Env**: tipada em `shared/config/ProductConfig.ts` + `template.config.ts` `REPO.env` (`consumers`, `schema: 'product'`,
  `advanced`). O shell Tauri **acrescenta** env ao sidecar (`sidecars/mod.rs:208-221,482`, `cmd.envs`) e o resto é
  herdado do processo pai. Prova: `CODM_AGENT_INACTIVITY_MS` vem de `~/.chrome-remote-desktop-session` no VPS e
  chega ao daemon. **A 0.13.4 não precisa mudar Rust.**
- **ACHADO CRÍTICO, fora do escopo mas urgente**: o daemon **não** escuta só em 127.0.0.1. `FastifyHttpRouter.listen`
  faz `host: '0.0.0.0'` (v0.13.3 `core/src/services/HttpRouter/FastifyHttpRouter.ts:55`), e o gateway Go faz
  `net.Listen("tcp", ":"+port)` (`api/go/core/module.go:298`). No VPS, com IP público, a API sem autenticação
  (47330) e o gateway ficam acessíveis da internet **a menos que o firewall barre**. Ver §9, passo 0.

## 3. Fluxo

```
agente --record_artifact--> artifact_artifacts (ref = path no VPS | URL)
PublishPanelSnapshot (15 s)
  assembleIssueTimeline (inalterada; o console não vê URL)
  -> ArtifactAccess.decorate(timeline, now)            [contexto artifact, serviço]
       LINK  -> access.url = ref   (só se o schema aceitar http/https)
       outros-> origin = ArtifactPublicOrigin.current()
                 (quick_tunnel: GET 127.0.0.1:20241/quicktunnel | fixed: env | off: nenhum)
              -> se servível (kind + raiz) e o listener está de pé:
                 access = { url: origin + /a/<id>?exp=<bucket>&sig=<hmac>, expiresAt }
  -> fingerprint(card COM access) -> envia só o que mudou
nuvem SyncPanel -> guarda jsonb -> GetPanelIssue -> painel: <a href> + <img>/<video> (CSP libera a origem)
navegador -> https://x.trycloudflare.com/a/<id>?exp&sig -> cloudflared (systemd) -> 127.0.0.1:47331
  -> ArtifactLinkServer -> ServeSignedArtifact (sig, exp, linha, kind, realpath em raiz) -> bytes (Range)
```

**Re-assinatura sem churn**: `exp = floor(now / 6h) * 6h + 24h`. A validade restante fica entre 18 h e 24 h, e a
URL é **estável dentro do bucket**. Assim o fingerprint só muda a cada 6 h, ou quando a origem muda (restart do
túnel → todas as issues reenviadas, 500 a cada 15 s). As constantes `LINK_TTL = 24h` e `LINK_BUCKET = 6h` são
declaradas no signer. Sem bucket, toda issue com artefato seria reenviada a cada 15 s.

## 4. Contrato (o mesmo commit nas duas linhas)

Em `shared/schemas/IssueTimelineItemSchema.ts`:

```ts
/** Where a viewer opens the artifact (fase 6): a signed proxy URL (expires) or a LINK's own URL. Optional:
 *  rows stored before it, and daemons that never send it, stay valid. */
export const ArtifactAccessSchema = z.object({
	url: z.url({ protocol: /^https?$/ }).max(2048),
	/** Absent for LINK (the URL is not ours to expire). */
	expiresAt: z.iso.datetime().optional(),
})
// membro ARTIFACT:
z.object({ kind: z.literal(ARTIFACT), id, at, artifactId: z.uuid(), artifactKind: z.enum(ArtifactKind), name: z.string(),
	access: ArtifactAccessSchema.optional() })
```

O objeto vem inteiro ou não vem (mesma postura do `ask`). Depois: `bun sdk` nas duas linhas. Na main, o
`typescript-cloud` ganha `access` no tipo do `GetPanelIssue`. No desktop, o tipo do body do `syncPanel` aceita o
campo. O `IssueTimelineItemSchema` não é registrado na OpenAPI como entidade: é DTO compartilhado e já trafega (NN4 ok).

## 5. Daemon (0.13.4, contexto `artifact`)

| Peça | Arquivo(s) | Notas |
|---|---|---|
| Config | `ProductConfig.ts`, `template.config.ts` (`consumers: ['apiTs']`, `schema: 'product'`, `advanced`), `.env.example` via `bun env:generate` | `CODM_ARTIFACT_ORIGIN` ∈ `off \| quick_tunnel \| fixed` (default `off`), `CODM_ARTIFACT_PORT` (default `47331`), `CODM_ARTIFACT_TUNNEL_METRICS_URL` (default `http://127.0.0.1:20241`), `CODM_ARTIFACT_PUBLIC_URL` (opcional, https) |
| Tabela de fontes | `artifact/services/ArtifactPublicOrigin/sources.ts` | `ARTIFACT_ORIGIN_SOURCES: Record<Source, { origin: Ctor; serves: boolean; shareLinks: boolean }>`: `off → {NoOrigin, false, false}`, `quick_tunnel → {QuickTunnelOrigin, true, true}`, `fixed → {FixedOrigin, true, true}`. O registry `real` faz **lookup** pela env, sem `if` (NN5). `shareLinks` controla o envio do `ref` de LINK: com o default `off`, **nenhuma** instalação 0.13.4 passa a mandar URLs de LINK para a nuvem |
| `ArtifactPublicOrigin` | abstrato + `QuickTunnelOrigin` / `FixedOrigin` / `NoOrigin` / `MockOrigin` | `current(): Promise<URL \| undefined>`. Quick tunnel: GET `<metrics>/quicktunnel`, timeout 2 s, cache 30 s. Parse por schema: `z.object({ hostname: z.union([z.url({protocol:/^https$/}), z.hostname().transform(h => 'https://' + h)]) })`. `""` (túnel ainda subindo) ou falha → `undefined` → nenhuma URL nesta rodada |
| `ArtifactLinkSigner` | abstrato + `HmacArtifactLinkSigner` (`<dataDir>/artifact-link.key`, 32 B, 0600, molde `FilePanelMemberKey`) + `MockArtifactLinkSigner` | `sign(id, now) → { path, expiresAt }`. `verify(id, exp, sig, now) → OK \| INVALID \| EXPIRED`. `sig = base64url(HMAC-SHA256(key, "a1\n"+id+"\n"+exp))`. Comparação com `timingSafeEqual` após checar o tamanho. Recusa `exp > now + TTL` |
| Política | `artifact/utils/servePolicy.ts` | `ARTIFACT_SERVE_POLICY: Record<ArtifactKind, …>`: IMAGE `image/*` inline · VIDEO `video/*` inline · AUDIO `audio/*` inline · FILE qualquer mime, `attachment` · LINK `proxied: false`. `servable(row, roots)` é função pura, usada no sign e no serve |
| Raízes | `artifact/utils/artifactRoots.ts` | `realpath(workspace do thread do artefato)` (threads.workspace_id → workspace_workspaces.path) ∪ `realpath(<dataDir>/media)`. Exclui o resto do `<dataDir>` (codm.db, cloud-session.json, *.key). Tabela `ARTIFACT_SERVE_DENY` (segmentos `.ssh .gnupg .aws .git`; nomes `.env*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`). `realpath(ref)` antes da contenção; abre o **realpath**, nunca o `ref` |
| `ArtifactAccess` | `artifact/services/ArtifactAccess` | `decorate(items, now)`: lê as linhas por id (repo), despacha por `ACCESS_BY_KIND` (LINK → ref, só se a fonte tem `shareLinks`; os outros → `servable` + origin + sign + `serverListening`), faz `ArtifactAccessSchema.safeParse` e **só então** anexa. Caso contrário, o item sai sem `access` |
| `ServeSignedArtifact` | `artifact/usecases/ServeSignedArtifact.ts` | in `{artifactId, exp, sig}` → out `{path, fileName, contentType, size, disposition}`. Erros nomeados: `ARTIFACT_LINK_INVALID` 403, `ARTIFACT_LINK_EXPIRED` 410, `ARTIFACT_NOT_FOUND` 404 (não existe, arquivo sumiu, sem issue) e `ARTIFACT_NOT_SERVABLE` 404 (kind/mime/raiz/deny) |
| `ArtifactLinkServer` | abstrato + `BunArtifactLinkServer` (`Bun.serve({ hostname: '127.0.0.1', port })`) + `NoArtifactLinkServer` (mock/integration/`off`) | Rota única `GET\|HEAD /a/:uuid`; o resto → 404 sem corpo. **Nunca** delega ao `MainRouter`. Reusa `parseRange` + `webStreamOf`, extraídos para `artifact/utils/byteStream.ts` e importados também pelo controller atual. Headers fixos: §7 |
| Ciclo de vida | `artifact/lifecycle.ts` | `start`: `server.start()` dentro de try/catch. Falha de bind → `logging.warn` + `listening=false` (o daemon do WhatsApp **não** cai). `shutdown`: `server.stop()`. Depois, `bun contexts:sync` |
| Gancho no sync | `issue/usecases/PublishPanelSnapshot.ts` | `timeline = await access.decorate(assembled.slice(-LIMIT), now)` **antes** do fingerprint. `assembleIssueTimeline` não muda |
| Declarações | `artifact/context.ts` (`reads: thread, workspace`), `issue/context.ts` (`consumes: artifact` → ArtifactAccess, services surface) | `bun contexts:check` |

## 6. Nuvem (main)

1. Schema (§4) + `bun sdk`.
2. CSP montada da config: `CODM_PANEL_ARTIFACT_ORIGINS` (ProductConfig + `REPO.env`, default `https://*.trycloudflare.com`)
   → `img-src 'self' data: <origens>` e `media-src <origens>`. Atualizar `PanelPage.test.ts:42`.
3. `PanelTask.tsx` `TaskArtifacts`: com `access` válido (`expiresAt` ausente ou no futuro) →
   `render={<a href target="_blank" rel="noopener noreferrer" />}`. IMAGE ganha
   `thumb={<img src loading="lazy" referrerPolicy="no-referrer" onError→glyph>}`. VIDEO/AUDIO/FILE só abrem. Expirado
   → tile sem link, com legenda "link expirado (o computador não sincroniza há 1 dia)". Trocar o texto de
   `panel.task.artifactsNote`.
4. Porta `TaskSurface`: adicionar `artifactHref?: (item: ItemOf<'ARTIFACT'>) => string | undefined`.
   `TaskConversation.ArtifactLine` despacha por mapa (`href` → `<a>`, `openArtifact` → `<button>`, nenhum → div; CMP-P18).
   `PanelTaskSurface` implementa a porta com a checagem de expiração. O desktop não muda. Respeitar o fence rail do
   painel (importar módulos folha).
5. `GetPanelBoard`: nada.

## 7. Segurança

- **Superfície**: só a porta 47331 em 127.0.0.1 é alcançável pelo túnel. Um teste-rail garante que o listener
  responde 404 a `/health`, `/threads/...` e `/openapi.json`.
- **Traversal**: nenhuma string do request vira path. O id resolve a linha, e o `ref` da linha passa por `realpath`,
  contenção em raiz (workspace do próprio thread + media) e deny. Symlink que aponta para fora → 404.
- **Assinatura**: HMAC-SHA256 sobre (versão, id, exp). `timingSafeEqual`. `exp` inteiro em segundos e limitado a
  `now + 24h`. Signer e verificador estão no mesmo processo, então o mesmo relógio vale para os dois (sem skew).
  Rotação: apagar `artifact-link.key` invalida todos os links, e o próximo sync re-assina. Nunca logar `sig` nem a URL completa.
- **Conteúdo**: content-type por extensão (`MimeTypeExtractor`) tem de casar com o prefixo do kind. Em toda resposta:
  `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox`
  (neutraliza SVG/HTML), `Referrer-Policy: no-referrer`, `Cache-Control: private, max-age=min(exp-now, 3600)`.
  FILE sai com `Content-Disposition: attachment`. Sem listagem: nenhuma rota de diretório.
- **Range**: o mesmo `parseRange` (206/416), necessário para o seek do `<video>`. Streaming com backpressure, sem
  teto de tamanho na leitura. Quick tunnels não têm SLA, então vídeos grandes podem ser lentos (aceito).
- **Escopo do que é servível**: só artefatos com `issue_id` (os que a timeline do painel lista). O link é uma
  capacidade portadora: quem tem o link do painel vê os artefatos por até 24 h, o mesmo nível de confiança do
  token do grupo.
- **Rate limit**: não há no daemon. A Cloudflare fica na frente; um abuso custa banda do VPS. Anotado.
- **LINK**: o `ref` passa a ir para a nuvem só quando a fonte declara `shareLinks` (não com `off`). É mudança de exposição. Só `http`/`https`. `javascript:` e `data:`
  são barrados pelo schema e o daemon os descarta antes.

## 8. Testes (com falsificador)

| Peça | Teste | Falsificador (o teste tem de falhar se…) |
|---|---|---|
| Schema (ambas) | ARTIFACT com e sem `access` parseia; `access.url='javascript:x'` é rejeitado | trocar `protocol` por `z.string()` |
| Nuvem SyncPanel→GetPanelIssue | `Panel.test.ts`: sync com `access` → issue devolve `access` | remover o campo do schema (strip) |
| CSP | `PanelPage.test.ts`: CSP contém a origem configurada em `img-src` e `media-src` | origem literal no código / env ignorada |
| Painel React | `PanelApp.test.tsx`: tile IMAGE com `access` vira `<a href>` + `<img>`; expirado não tem `href` | ignorar `expiresAt` |
| Signer | sign→verify OK; 1 bit da sig trocado → INVALID; `now>exp` → EXPIRED; `exp>now+TTL` → INVALID; mesmo bucket → mesma URL | comparar com `===` (teste de tamanho diferente) / exp não-bucketado |
| QuickTunnelOrigin | stub HTTP `{"hostname":"a-b.trycloudflare.com"}` → `https://a-b…`; `""`/500/timeout → `undefined` | concatenar sem schema |
| Política/raízes | ref no workspace → ok; `../` + symlink para `/etc/passwd` → NOT_SERVABLE; `<dataDir>/codm.db` → NOT_SERVABLE; `.env` → NOT_SERVABLE; IMAGE com `.html` → NOT_SERVABLE | checar a contenção no `ref` cru em vez do realpath |
| ServeSignedArtifact (integration) | 200 inteiro, 206 com Range, 416, 410, 403, 404 LINK | — |
| Listener (Bun, porta 0) | só `/a/:uuid` responde; `/health` → 404; bind ocupado → boot segue e `decorate` não emite URL | `start` sem try/catch |
| PublishPanelSnapshot | com origem → ARTIFACT leva `access`; 2 rodadas no mesmo bucket → 2ª envia 0 issues; origem nova → reenvia; `access` inválido nunca é enviado | `decorate` depois do fingerprint / exp=now+24h |
| Rails | `bun contexts:check`, `bun env:generate --check`, `bun tsc`, `bun lint` | — |

## 9. Operação no VPS

0. **Antes de tudo**: `ss -ltnp` para ver 47330/porta do gateway em `0.0.0.0`. Se estiverem, `ufw default deny incoming`
   + `ufw allow OpenSSH` (e o que o CRD precisar), e conferir de fora. Follow-up de código: `API_HOST`/`CHANNEL_HOST`
   declarados (default `127.0.0.1`) no Fastify e no Go.
1. Instalar `cloudflared` do repositório apt da Cloudflare, com **versão fixada**. Não pode existir
   `~/.cloudflared/config.yml` (quick tunnel recusa).
2. `/etc/systemd/system/cloudflared-codm.service`:
   ```ini
   [Unit]
   Description=codm artifacts quick tunnel
   After=network-online.target
   Wants=network-online.target
   [Service]
   DynamicUser=yes
   ExecStart=/usr/bin/cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:20241 --url http://127.0.0.1:47331
   Restart=always
   RestartSec=5
   NoNewPrivileges=yes
   ProtectSystem=strict
   ProtectHome=yes
   [Install]
   WantedBy=multi-user.target
   ```
   Usar `127.0.0.1`, não `localhost` (evita ir para `::1` enquanto o listener está só em IPv4).
   `systemctl enable --now cloudflared-codm`.
3. Em `~/.chrome-remote-desktop-session`: `export CODM_ARTIFACT_ORIGIN=quick_tunnel`. Atualizar a 0.13.4 (updater) e
   `systemctl restart chrome-remote-desktop@gabriel`.
4. Verificar: `curl -s 127.0.0.1:20241/quicktunnel` → `{"hostname":"….trycloudflare.com"}`;
   `curl -sI https://<host>/a/x` → 404; `curl -sI https://<host>/health` → 404. Depois, abrir uma tarefa com
   screenshot no painel.

**Confiança na descoberta (Q5)**: confirmado no fonte do cloudflared (master, `metrics/metrics.go`). A rota
`/quicktunnel` responde `{"hostname":"%s"}` com o hostname cru do serviço de quick tunnel. Sem `--metrics`, o padrão
tenta `localhost:20241..20245`, por isso fixamos a porta. **Inferido**: o hostname vem sem esquema (o
`normalizeQuickTunnelURL` só acrescenta `https://` para exibir). O schema aceita as duas formas, e o passo 4 confirma.
O modo protegido de quick tunnel (`quicktunnelauth`) só liga com a flag de e-mails permitidos, que não usamos.

## 10. Rollout

1. **Nuvem primeiro** (main → Railway): schema + CSP + UI. Daemons 0.13.3 seguem válidos (campo opcional). Se a
   0.13.4 fosse antes, a nuvem descartaria `access` e o fingerprint lembraria o envio. Só a virada do bucket
   (≤ 6 h) corrigiria.
2. **Desktop 0.13.4**: branch `release/0.13.4` a partir da tag `v0.13.3`. A adição do schema é **reaplicada à mão**: o arquivo difere entre as linhas, então um cherry-pick não casa o contexto do hunk. Cada linha regenera o próprio SDK.
   Release pelo fluxo normal. Não sai de main (memória: estável só com OK do dono).
3. **VPS**: §9 (o passo 0 pode ser feito já).

## 11. Plano por fatias

- **N1 (main)**: `shared/schemas/IssueTimelineItemSchema.ts` (+teste), `bun sdk` (`packages/client/dist/typescript/**`), `panel/usecases/Panel.test.ts`.
- **N2 (main)**: `shared/config/ProductConfig.ts`, `template.config.ts`, `.env.example`, `panel/controllers/PanelPage.ts` (+`.test.ts`).
- **N3 (main)**: `app/react/src/panel/PanelTask.tsx`, `PanelTaskSurface.tsx`, `components/task/TaskSurface.tsx`, `TaskConversation.tsx`, i18n (`panel.task.artifactsNote`, legenda de expirado), `panel/PanelApp.test.tsx`, `panelFixtures.ts`.
- **D1 (desktop)**: reaplicar à mão as linhas adicionadas no N1 (`ArtifactAccessSchema` + `access` no membro ARTIFACT) sobre o arquivo da v0.13.3, depois `bun sdk` local. Não é cherry-pick: o contexto difere e o SDK gerado é outro.
- **D2 (desktop)**: config (§5), `artifact/services/{ArtifactLinkSigner,ArtifactPublicOrigin}/*`, `artifact/utils/{servePolicy,artifactRoots,byteStream}.ts`, `artifact/errors`, `artifact/registry.ts` (+testes).
- **D3 (desktop)**: `artifact/usecases/ServeSignedArtifact.ts`, `artifact/services/ArtifactLinkServer/*`, `artifact/lifecycle.ts`, `controllers/GetArtifactContent.ts` (importa `byteStream`), `bun contexts:sync`.
- **D4 (desktop)**: `artifact/services/ArtifactAccess`, `issue/usecases/PublishPanelSnapshot.ts` (+`.test.ts`), `issue/context.ts`, `artifact/context.ts`.
- N e D andam em paralelo. O único ponto de contato são as **linhas adicionadas** ao schema, idênticas nas duas linhas. O resto do arquivo e o SDK gerado diferem.

## 12. Riscos abertos

- O daemon e o gateway escutam em `0.0.0.0` (§2): exposição real se não houver firewall.
- Screenshots gravados fora do workspace (ex.: `/tmp`, Playwright fora do cwd) não são servíveis e ficam sem link.
  Mitigação futura: o `RecordArtifact` copia para `<dataDir>/media` (o `MediaStore.stage` já existe).
- Dentro do workspace, um `.env` com outro nome (`secrets.json`) passaria como FILE. O deny é uma heurística. Opção:
  servir FILE só de `<dataDir>/media`.
- Issues arquivadas há mais de 48 h saem do sync. Os links delas morrem em ≤ 24 h e o painel mostra "expirado".
- Restart do cloudflared muda o hostname: links mortos por alguns segundos até minutos (reenvio de 500 a cada 15 s).
  Daemon offline por mais de 24 h deixa todos os links expirados.
- Quick tunnel não tem SLA e pode mudar (rota `/quicktunnel` não documentada como API estável). Fixar a versão do cloudflared.
- O `ref` de LINK passa a ir para a nuvem quando o túnel está ligado: exposição nova a validar com o dono.
- **A política de raízes não foi medida**: ninguém leu o banco, então não se sabe onde caem os `ref` reais. Antes da
  D2, pedir ao dono uma amostra somente leitura (`SELECT kind, ref FROM artifact_artifacts ORDER BY recorded_at DESC LIMIT 50`).
  Se a maioria estiver fora do workspace/media, o design principal passa a ser copiar para `<dataDir>/media` no
  `RecordArtifact`, não uma mitigação futura.
- **Grau de confiança**: o `/quicktunnel` e o formato JSON foram verificados no fonte. O hostname sem esquema é
  inferido. A herança de env pelo sidecar (sem mudança em Rust) vem das notas de operação, não do código. O
  `config.yml` bloquear o quick tunnel vem de memória. A unit com `DynamicUser` não foi testada.
