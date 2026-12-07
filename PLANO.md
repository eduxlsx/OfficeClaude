# OfficeClaude — plano de construção

O OfficeClaude é o Habblaud (MIT, crédito em `LICENSE`) com **todas as funções do escritório**, **sem a conta do
Habblaud World** e com uma **rede local sem servidor central**: cada instalação escolhe o nome da pessoa e do escritório
e aparece para os colegas conectados na mesma rede.

Este arquivo é o contrato de trabalho dos dois devs. Leia inteiro antes de começar.

## 1. Regras que valem para todo mundo

- Só se mexe na pasta do OfficeClaude. Nada fora dela.
- Sem `git commit`/`push`. Sem rodar `mod:install`, `hooks:install`, `usage:install`, `codex:install`,
  `service:install` (mexem na configuração do Claude Code do usuário). Não parar o Habblaud da porta 4747.
- Cada arquivo tem **um** dono (seção 6). Precisa mudar arquivo do outro? Peça (ou anote em "Pedidos entre devs",
  seção 9 — só o arquiteto/QA edita esta seção depois; cada dev anota pedidos no próprio relatório final).
- O OfficeClaude **nunca** fala com `habblaud.com` nem com servidor de terceiros algum. Aceitação:
  `grep -rn "habblaud\.com" . --exclude-dir=node_modules` vazio (exceto o `LICENSE`/crédito, que não cita o domínio).
- Nenhum servidor de terceiros: a rede local é entre as máquinas da LAN, e a rede online (`server/mesh/`) é ponto a ponto
  entre as máquinas dos membros (e o roteador de cada um, por UPnP-IGD/NAT-PMP, só para abrir a porta). O segredo e o
  código de convite ficam em `<dataDir>/mesh.json` (0600) e nunca vão para log nem para o resumo.
- O resumo de rede tem **dados reais** desta máquina (nada inventado ou inflado) e **nunca** leva caminhos, nomes de
  pasta/sala, títulos de sessão, prompts, atividades, tarefas, e-mails, organização, configDir, ids locais nem nomes de
  personagem editados.
- Todo texto visível: `tr('texto em PT')` + tradução em `shared/locales/` (`npm run i18n:check`). Mudança visível entra
  em "Não lançado" no `CHANGELOG.md` (dono: dev B; dev A manda o texto no relatório).
- Atenção ao nome: `client/src/world/` (Sim, render, layout, camera, social, `api.ts`) é o **motor do escritório** e
  FICA. Só sai o que é "Habblaud World" (lista na seção 3). Nunca apague/substitua por "world" às cegas.

## 2. O que o arquiteto já fez

1. Cópia do Habblaud (commit `70a4216`, versão 1.0.6) para esta pasta, **sem**: `.git`, `node_modules`, `dist`,
   `.claude`, `.github`, `scripts/assets/.cache`, `docs/world`, `docs/screenshots/world-*.png`, `server/world/`,
   `server/test/fake-world.ts`, `client/src/net/world*.ts`, `client/src/ui/world/`, `client/src/world/city/`,
   `client/src/world/visit-social.*`, `scripts/world-shots.mjs`, `README.es.md`, `README.fr.md`.
   **Consequência:** o projeto hoje NÃO compila (`npm run typecheck` acusa os imports das pastas que saíram). Fechar
   esses buracos é a primeira tarefa de cada dev, na sua metade.
2. Renomeação global (código, testes, locales, docs, nomes de pasta):
   - `HABBLAUD_*` → `OFFICECLAUDE_*`; `Habblaud` → `OfficeClaude`; `habblaud` → `officeclaude` (inclui `~/.officeclaude`,
     `habblaud:prefs` → `officeclaude:prefs`, `habblaud.service`, `habblaud-vitest-`, `/officeclaude`, `window.officeclaude`).
   - **Preservados de propósito** (para os devs acharem e removerem): `Habblaud World`, `HABBLAUD_WORLD*`,
     `habblaud.com`, `github.com/marmottajr/habblaud`.
   - `mod/habblaud*` → `mod/officeclaude`, `mod/officeclaude-codex`, `mod/officeclaude-mensagens`,
     `mod/officeclaude-permissoes` (+ testes `officeclaude.test.ts`, `officeclaude-mensagens.test.ts`); marketplace
     `officeclaude`.
   - Portas: 4747 → **4848** (local), 4748 → **4851** (remota/celular). Os números "alternativos" que já existiam em
     testes/docs foram afastados antes (4848→4949, 4850→4950, 4851→4951) para não colidir.
3. `package.json`: `name` `officeclaude`, versão `0.1.0` (marketplace e `plugin.json` também), descrição nova, **sem**
   `repository`/`homepage` (o UpdateChecker se desliga sozinho sem repo — não anuncia versões do Habblaud), sem o script
   `shots:world`. `plugin.json` sem homepage/repository.
4. `server/config.ts` já tem `findRoot()` com `name === 'officeclaude'`, porta 4848 e `dataDir` `~/.officeclaude`
   (vieram da renomeação global). Título da página (`client/index.html`) = OfficeClaude.
5. Contrato da rede em `shared/network/` (seção 4) e campos opcionais `meta.identity`, `meta.network` e
   `AccessInfo.network` em `shared/types.ts`.
6. `shared/locales/net-server.ts` (dicionários dos textos novos do servidor, mesclados no fim de `en.ts`/`es.ts`/`fr.ts`).
7. `npm install` próprio (não depende do `node_modules` do Habblaud). Aviso: o npm 11 não rodou os install scripts de
   `esbuild` e `node-pty` (`allowScripts`); o esbuild usa o binário do pacote de plataforma e o node-pty tem prebuilds.
   Se o terminal interativo não subir, rodar `npm install-scripts approve node-pty` (decisão do usuário).

## 3. O que muda em relação ao Habblaud

| Área | Habblaud | OfficeClaude |
|---|---|---|
| Conta | Habblaud World (cadastro, login, altcha, token do dispositivo, uplink, cidade, likes, denúncias) | Removida. Identidade local: nome + escritório, id aleatório em `<dataDir>/identity.json` |
| Rede | WebSocket para `server.habblaud.com` | Porta de rede só leitura (4849, 0.0.0.0) + descoberta UDP (4850) + `OFFICECLAUDE_PEERS`; cache `<dataDir>/peers.json` |
| Visita | Prédios da cidade do World | Escritório de um par, desenhado a partir do resumo dele |
| Portas | 4747 / 4748 | 4848 local / 4851 remota / 4849 rede / 4850 UDP |
| Dados | `~/.habblaud` | `~/.officeclaude` (sem migração de `~/.codetown`: `server/legacy.ts` sai) |
| Mod | `habblaud`, `habblaud-permissoes`, `habblaud-mensagens` | `officeclaude`, `officeclaude-permissoes`, `officeclaude-mensagens` (porta 4848, `~/.officeclaude/usage`) |
| Contas do Claude Code | várias, uso 5h/semanal | **igual** (server/accounts continua) |

Sai por completo (o que ainda restou na cópia): `shared/world/{protocol,api,scene,city,projection,names-rules,
schema.json,schema-validator,social-labels,intro,README.md}` (+ testes, `labels.test.ts`), `client/src/world/visit/*`
(reescrita como visita a par), `client/src/world/seasonal-world.test.ts`, `server/legacy.ts`(+teste), as rotas
`/api/world*`, `meta.world`, `AccessInfo.world`, `HABBLAUD_WORLD*`, `worldLine` do docker-up.

Fica (mudar de lugar é opcional, dev B decide): `shared/world/appearance-flat.ts`(+test), `traits.ts`,
`floor-names.ts`, `floor-labels.ts`(+test), `office-from-world.ts`(+test, adaptar), `visit-sample.ts` (adaptar). Usados por
`client/src/art/character/appearance.ts`, `client/src/world/social/persona.ts`, `client/src/world/social/wallet.ts`.

## 4. Contrato (`shared/network/`)

Arquivos: `shared/network/types.ts`, `shared/network/routes.ts`, `shared/network/identity.ts` (+ `identity.test.ts`).
Leia os comentários dos tipos: são a especificação.

**Tipos**: `NetIdentity`, `NetIdentityUpdate`, `NetIdentityResponse`, `NetOfficeSummary` (com `NetFloor`, `NetAgent`,
`NetAgentCounts`, `NetAccountUsage`), `NetPing`, `NetAnnounce` (UDP), `NetPeer`, `NetPeerCacheFile`, `NetPeersResponse`,
`NetStatus`, `NetMeta`, `NetIdentityMeta`. Constantes `NET_APP`, `NET_PROTOCOL_VERSION`, `NET_DEFAULTS` (portas e
intervalos), `NET_LIMITS`. Funções `parseIdentityName`, `isIdentityId`.

**Rotas da porta local (4848)** — `NET_LOCAL_ROUTES`, só porta local + Host loopback (senão 403 `local_only`):

| Rota | Método | Resposta |
|---|---|---|
| `/api/net/identity` | GET | `NetIdentityResponse` |
| `/api/net/identity` | PUT `NetIdentityUpdate` | `NetIdentityResponse` (400 `{error}` se `parseIdentityName` recusar) |
| `/api/net/peers` | GET | `NetPeersResponse` (página faz polling ~5 s com o painel aberto) |
| `/api/net/refresh` | POST | 202 (consulta todos os pares agora) |

**Rotas da porta de rede (4849, 0.0.0.0)** — `NET_PUBLIC_ROUTES`, handler próprio, só GET/HEAD, 404/405 no resto, sem
CORS, `Cache-Control: no-store`:

| Rota | Resposta |
|---|---|
| `/api/net/office` | `NetOfficeSummary` |
| `/api/net/ping` | `NetPing` |

**Snapshot (SSE existente `/api/stream` e `/api/snapshot`)**: `meta.identity: NetIdentityMeta` (a página abre a tela de
primeira abertura se `configured === false` e `access.local`), `meta.network: NetMeta` (chip "N online"). Sem evento SSE
novo: mudança de identidade aparece no próximo snapshot (o servidor republica o snapshot após o PUT).
**`/api/access`**: `network: true` na porta local com Host loopback (a página só mostra edição/painel com isso).

**Visita**: ids da visita com prefixo `PEER_ID_PREFIX = 'peer:'` (substitui `world:`; ajustar `wallet.ts` e testes).

**Variáveis novas** (dev A, `server/config.ts`): `OFFICECLAUDE_NETWORK` (0 desliga porta de rede + UDP + polling),
`OFFICECLAUDE_NETWORK_PORT` (4849), `OFFICECLAUDE_DISCOVERY_PORT` (4850; `0` desliga só o UDP),
`OFFICECLAUDE_PEERS` (`host:porta,host:porta`; porta omitida = 4849).

Mudança no contrato: só o dev A edita `shared/network/*`, e só de forma aditiva; anotar abaixo e avisar o dev B.

### Registro de mudanças do contrato
- Fase 4 (rede online própria), aditivo:
  - `NetOfficeSummary.level?: number` (inteiro 1..50, `NET_LEVEL`); fora da faixa, `parseNetSummary` recusa o resumo.
    Vem de `NetworkService.setLevelSource(fn)`; sem gancho, o campo não sai.
  - `NetPeerSource` ganhou `'mesh'` (resumo por push da malha; par só da malha nunca é consultado por HTTP).
  - `NET_DEFAULTS.meshPort = 4852` (`OFFICECLAUDE_MESH_PORT`, `0` desliga; `OFFICECLAUDE_MESH_UPNP=0` não pede a porta
    ao roteador).
  - `shared/network/mesh.ts`: `MeshStatus`, `MeshMemberView`, `MeshPortStatus`, `MeshAction`, `MESH_LIMITS`,
    `MESH_CODE_PREFIX`.
  - `NET_LOCAL_ROUTES.mesh = '/api/net/mesh'`: GET -> `MeshStatus` (com o código); POST `MeshAction`
    (`create` | `join` + `code` | `rotate` | `leave`) -> `MeshStatus` (400 código inválido, 409 malha desligada).
- Ao vivo, visitas e empréstimos, aditivo:
  - `NetAgent` ganhou `act?` (`NetAct`, `shared/network/live.ts`), `role?` (`WorkType`), `traits?` (até 4 `TraitId`) e
    `mood?` (inteiro 0..100); `name` passa a ser o nome atual do personagem (editado ou não). `parseAgent` recusa valores
    fora disso.
  - `shared/network/social.ts`: `SOCIAL_LOCAL_ROUTES` (`/api/net/visit`: POST `{peer, op, floor?}` -> 204;
    `/api/net/loans`: GET -> `LoansResponse`, POST `LoanAction`), `VISIT_HEADER` (`x-officeclaude-visit: id;op;andar`
    na consulta da rede local, conferido pelo IP do par), `GuestInfo`, `LoanView`, `LoanMessage`.
  - Malha: mensagem `dm` (`SignedDirect`: id, pub, to, seq, kind `visit` | `loan`, body JSON até 4096 bytes, assinatura
    ed25519 sobre `oc-mesh-dm|...`), só de quem tem a chave fixada, com janela de tempo e vistos por `id:seq`; vai
    direto ao destino se houver conexão, senão por inundação com TTL.

### Rede online (`server/mesh/`)
- Porta TCP 4852, só escutando enquanto a máquina está numa rede. Código de convite `OC1-` + base32(versão, segredo de
  32 bytes, até 3 endpoints ip:porta, 2 bytes de conferência).
- Handshake: X25519 efêmero de cada lado; HKDF-SHA256(segredo | ECDH, sal = transcrição) -> uma chave AES-256-GCM por
  direção, com contador de 64 bits exigido em sequência (anti-replay); prova HMAC-SHA256 do segredo sobre a transcrição
  (os dois nonces e as duas chaves efêmeras), com papel no texto, no padrão de `server/codex/key.ts`. Sem a prova, a
  conexão cai e o IP entra em backoff (2 s dobrando até 10 min).
- Cada escritório tem uma chave ed25519: assina o cartão (id, endpoints, alcançável) e cada resumo (id, seq, payload).
  A primeira chave vista para um id fica fixada; o hello assina a transcrição do handshake. Um membro que repassa não
  consegue forjar o resumo de outro. O resumo passa pelo mesmo `parseNetSummary`.
- Mensagens: `hello`, `cards`, `env` (resumo ou bye assinado, com TTL 4) e `bye`. Quadro de no máximo 128 KiB e 600
  mensagens por minuto por conexão.
- Alcance: UPnP-IGD (SSDP + SOAP `AddPortMapping`/`GetExternalIPAddress`) e NAT-PMP de reserva, só com o roteador da
  LAN; IPv6 global anunciado direto; quem não é alcançável fica pendurado em quem é, que repassa com TTL e
  deduplicação por (id, seq). Até 8 vizinhos de saída, 32 de entrada e 256 membros.
- Limite honesto: sem nenhum membro alcançável não há conexão sem um terceiro; a aba Online diz isso e sugere abrir a
  porta 4852, usar uma VPN (Tailscale) ou ter um membro com IP público.

## 5. Estrutura de pastas (alvo)

```
OfficeClaude/
  PLANO.md  LICENSE (MIT, crédito original)  README.md  CHANGELOG.md  package.json
  shared/
    network/            contrato da rede (tipos, rotas, validação de nome)       [A]
    world/              só appearance-flat, traits, floor-names, floor-labels,     [B]
                        office-from-world -> (opcional) shared/network/office-from-peer.ts
    locales/            en/es/fr [B]; net-server.ts [A]
    types.ts            [A]
  server/
    net/                NOVO [A]: identity.ts (IdentityStore), summary.ts (projectNetSummary pura + teste de chaves
                        e canário), ids.ts (ids opacos f_/a_), tokens.ts (de server/world/tokens.ts do Habblaud),
                        listener.ts (porta 4849), discovery.ts (UDP 4850), peers.ts (polling + PeerCache peers.json),
                        routes.ts (/api/net/* locais), status.ts
    index.ts config.ts http/app.ts model/office.ts build.ts ...          [A]
  client/src/
    ui/first-run.ts     NOVO [B] tela de primeira abertura (nome + escritório)
    ui/network.ts       NOVO [B] painel "Rede" (pares, online/offline, consumo, Visitar)
    ui/network-model.ts NOVO [B] lógica pura do painel (+ teste)
    net/network.ts      NOVO [B] cliente das rotas /api/net/*
    world/visit/        reescrita [B] visita a par (canvas próprio, OfficeStore, pushReplay)
  mod/officeclaude*     [A]
  scripts/              [A]
```

## 6. Divisão de trabalho e arquivos EXCLUSIVOS

### Dev A — servidor, rede, mod, scripts, empacotamento

Dono exclusivo de:
- `server/**` (tudo, inclusive `server/README.md`, `server/tsconfig.json`, testes)
- `scripts/**` (inclusive `i18n-check.ts`)
- `mod/**` (inclusive `mod/README.md`)
- `shared/network/**`, `shared/types.ts`, `shared/locales/net-server.ts`
- `package.json`, `package-lock.json`, `vitest.config.ts`, `Dockerfile`, `docker-compose.yml`, `.dockerignore`,
  `.npmrc`, `.claude-plugin/**`

Tarefas:
1. **Remover o World do servidor**: `server/index.ts` (imports e blocos do World, `worldSocketUrl`, `world:` no Office e
   no createApiHandler, logs, stop no shutdown, migração legada `migrateLegacyStateDir`/`legacyEnvWarning`),
   `server/config.ts` (`WorldConfig`, `parseWorldConfig`, `worldSocketUrl`, `DEFAULT_WORLD_URL`...),
   `server/http/app.ts` (dep `world`, bloco `/api/world`, `world:` em `/api/access`), `server/model/office.ts`
   (`WorldMeta`), `server/build.ts` (mover `BuildInfo` para lá), `server/legacy.ts`(+teste) e todos os usos (scripts de
   install também), `shared/types.ts` (`WorldMeta`, `meta.world`, `AccessInfo.world`). Testes: `config.test.ts`,
   `http/remote.test.ts` (trocar o bloco das rotas world por: `/api/net/identity`, `/api/net/peers`, `/api/net/refresh`
   pela porta remota = 403), `test/docker-up.test.ts` + `scripts/docker-up.ts` (`worldLine`).
   **Primeiro passo** (antes de rodar o servidor): tirar a migração legada (`~/.codetown` → `~/.officeclaude`).
2. **Identidade local**: `server/net/identity.ts` (`<dataDir>/identity.json`, id `crypto.randomBytes(8).hex`,
   gravação atômica), rotas GET/PUT `/api/net/identity`, `meta.identity` no snapshot, `AccessInfo.network`.
3. **Resumo**: `server/net/summary.ts` `projectNetSummary(snapshot, identity, tokens, accounts, now)` pura,
   whitelist campo a campo, filtra demo (`isDemoId`), kinds main/sub, status working/waiting/idle/shell (shell→idle),
   limites `NET_LIMITS`, ids opacos (`server/net/ids.ts`), nomes `pickName(id opaco)`, aparência
   `flattenAppearance` (de `shared/world/appearance-flat.ts`: importe pelo caminho que o dev B deixar; combinem cedo —
   proposta: o arquivo **fica** em `shared/world/appearance-flat.ts`), rótulo de andar de `shared/world/floor-names.ts`.
   Testes: chaves permitidas + canário (caminho, nome de sala, e-mail, título, prompt nunca aparecem).
   Tokens: `server/net/tokens.ts` (soma tokensIn+tokensOut de `DayStatsService.day(key, tz, 'real')`, dia e 7 dias).
4. **Porta de rede**: `server/net/listener.ts`, `http.createServer` próprio em `0.0.0.0:4849`, só as duas rotas,
   erros de bind logados sem derrubar o servidor principal (`NetStatus.error`).
5. **Descoberta UDP**: `server/net/discovery.ts` com `node:dgram`, broadcast `255.255.255.255` + broadcast de cada
   interface (reusar `server/remote/tls.ts lanAddresses`), `NetAnnounce` a cada 10 s, `bye` ao desligar, validação
   estrita (tamanho, tipos, `parseIdentityName`, `isIdentityId`), ignora o próprio id.
6. **Pares**: `server/net/peers.ts`: lista de LAN + `OFFICECLAUDE_PEERS`, `fetch` com timeout de 4 s a cada 15 s,
   validação estrita do `NetOfficeSummary` (limites, tipos; descarta campos extras), offline após 45 s, cache
   `<dataDir>/peers.json` (`NetPeerCacheFile`, carregado no start, gravado com debounce), rotas GET `/api/net/peers` e
   POST `/api/net/refresh`, `meta.network` no snapshot.
7. **Config**: `OFFICECLAUDE_NETWORK`, `OFFICECLAUDE_NETWORK_PORT`, `OFFICECLAUDE_DISCOVERY_PORT`,
   `OFFICECLAUDE_PEERS` em `server/config.ts` (+ testes). Porta remota padrão 4851 já trocada; conferir
   `server/http/remote.ts` e `scripts/remote-mdns.ts`.
8. **Mod e scripts**: conferir `mod/officeclaude*` (porta 4848, `OFFICECLAUDE_PORT`, `~/.officeclaude/usage`,
   `/officeclaude`), remover limpeza de legado `codetown` de `scripts/mod-install.ts` (nunca desinstalar plugins
   `habblaud*`), `scripts/docker-up.ts`, `Dockerfile`/`docker-compose.yml` (serviço/volume/container `officeclaude`,
   porta 4848, expor 4849/tcp; documentar que UDP de descoberta não atravessa o NAT do Docker Desktop).
9. Textos novos do servidor: tradução em `shared/locales/net-server.ts`. Textos do servidor que **saem** deixam chaves
   "sobrando" em en/es/fr: o dev B limpa (passe a lista no relatório, se quiser).
10. Entregar com `npm run typecheck` (parte do servidor: `tsc -p server/tsconfig.json`) e `npx vitest run server mod
    shared/network` verdes. Mandar no relatório o texto para o CHANGELOG.

### Dev B — página, shared do escritório, i18n e documentação

Dono exclusivo de:
- `client/**` (inclusive `client/index.html`, `client/public`)
- `shared/**` **exceto** `shared/network/**`, `shared/types.ts` e `shared/locales/net-server.ts`
  (ou seja: `shared/world/**`, `shared/locales/{en,es,fr,all,none}.ts`, `shared/i18n.ts`, os demais `shared/*.ts`)
- `tsconfig.json` (raiz), `vite.config.ts`, `.gitignore`
- `README.md`, `README.pt-BR.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `CLAUDE.md`, `AGENTS.md`, `SECURITY.md`,
  `docs/**`, `LICENSE` (só conferir; não mexer no crédito)

Tarefas:
1. **Remover o World do client**: `client/src/app.ts` (`cityHost`, imports da cidade, `city` no createUI,
   `window.officeclaude`), `client/src/ui/index.ts` (imports e blocos do World, atalhos, `toggleWorld`, `visitOwn`),
   `ui/settings.ts` (`WorldThemeLink`), `ui/topbar.ts` (`worldBtn` → `networkBtn` `tr('Rede')`), `ui/context.ts`
   (`toggleWorld` → `toggleNetwork`, `visitPeer(id)`), `ui/prefs.ts` (`worldVisitNotify`; migração `codetown` sai),
   `ui/timelapse.test.ts` (4º parâmetro `city`), `client/src/world/seasonal-world.test.ts` (apagar).
2. **shared/world**: apagar `protocol`, `api`, `scene`, `city`, `projection`, `names-rules`, `schema.json`,
   `schema-validator`, `social-labels`, `intro`, `labels.test.ts`, `README.md` (+ testes). Manter
   `appearance-flat`, `traits`, `floor-names`, `floor-labels` **no mesmo caminho** (o dev A importa
   `appearance-flat` e `floor-names` no resumo). Adaptar `office-from-world.ts` para receber `NetOfficeSummary`/
   `NetFloor` (pode virar `shared/world/office-from-peer.ts`), prefixo `PEER_ID_PREFIX`, e `visit-sample.ts` como
   amostra `NetOfficeSummary`. Ajustar `client/src/world/social/wallet.ts` e `client/src/world/sim/world-visit.test.ts`.
3. **Primeira abertura**: `client/src/ui/first-run.ts` (`<dialog>` com `tr('Seu nome')`, `tr('Nome do escritório')`,
   validação `parseIdentityName`, PUT `/api/net/identity`); abre depois do splash se `meta.identity.configured === false`
   e `access.local`/`access.network`.
4. **Configurações**: grupo "Identidade" (editar nome/escritório) e grupo "Rede" (ligada, porta, endereços LAN, id
   curto) em `client/src/ui/settings.ts`.
5. **Painel "Rede"**: `client/src/net/network.ts` (GET/PUT identity, GET peers, POST refresh),
   `client/src/ui/network-model.ts` (pura + teste), `client/src/ui/network.ts` (lista: você no topo; pares com
   online/offline e "visto há", escritório, salas/andares, agentes trabalhando/esperando/ocioso, tokens dia/semana,
   uso 5h/semanal por conta via `ui/usage-row.ts`, versão, botão Visitar). Chip "N online" na barra via
   `meta.network`. Textos de pares só com `h()`/`textContent` (nunca `innerHTML`).
6. **Visita a par**: reescrever `client/src/world/visit/` (canvas por cima, `world.setSuspended(true)`, Esc volta,
   `new OfficeStore({search:''})` + `createWorld(canvas, store, {visit:true})` + `store.pushReplay(snap)`, atualizar
   a cada poll com patch para não reiniciar personagens). Sem likes/carimbos/leave.
7. **i18n**: remover chaves do World e chaves sobrando em `en.ts`/`es.ts`/`fr.ts`, traduzir os textos novos do client;
   `npm run i18n:check` sem "sem tradução" nem "sobrando" (o servidor usa `net-server.ts`).
8. **Docs**: `README.md` (português; `README.pt-BR.md` pode virar o principal ou sair), `CHANGELOG.md` novo (seção
   `## [Não lançado]` + `## [0.1.0]` — `server/test/release.test.ts` exige a seção da versão do package.json),
   `CLAUDE.md`/`AGENTS.md` sem o aviso do World (o OfficeClaude não fala com o World), `CONTRIBUTING.md`, `SECURITY.md`
   (sem link do GitHub do Habblaud), crédito ao Habblaud.
9. Entregar com `tsc --noEmit -p tsconfig.json` e `npx vitest run client shared` verdes.

## 7. Integração e ordem

- Os dois trabalham em paralelo desde já. O contrato está pronto; ninguém espera o outro para começar.
- Pontos de costura (combinar cedo): `shared/world/appearance-flat.ts` e `floor-names.ts` ficam no lugar (A importa,
  B é dono); `shared/types.ts` (A) já tem `meta.identity`, `meta.network`, `AccessInfo.network` — B só consome. A
  remove `meta.world`/`AccessInfo.world`; B remove quem os lia no client.
- No fim: `npm run typecheck`, `npm test`, `npm run i18n:check`, `npm run build`, e
  `grep -rn "habblaud\.com\|HABBLAUD_\|Habblaud World" . --exclude-dir=node_modules --exclude-dir=dist` vazio (o crédito
  "baseado no Habblaud" no README/LICENSE pode ficar).

## 8. Como testar (agente de testes)

- `npm run dev` (4848) ou `npm run build && npm start`. Rodar duas instâncias na mesma máquina:
  `OFFICECLAUDE_DATA_DIR=/tmp/oc2 OFFICECLAUDE_PORT=4858 OFFICECLAUDE_NETWORK_PORT=4859 OFFICECLAUDE_PEERS=127.0.0.1:4849`
  (UDP 4850 é compartilhado só por uma; a segunda usa `OFFICECLAUDE_DISCOVERY_PORT=0` ou a lista manual).
- Conferir: primeira abertura, edição em Configurações, `/api/net/office` sem campos proibidos, par aparece online e
  vira offline ao parar, `peers.json` guarda o último resumo, visita desenha os andares, porta 4849 recusa POST/outras
  rotas, porta remota recusa `/api/net/*`.

## 9. Pedidos entre devs

- (vazio)
