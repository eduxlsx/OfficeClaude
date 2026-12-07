# Novidades

O que entrou em cada versão do OfficeClaude. Cada versão tem a sua seção aqui (`npm run release` usa o texto dela
como notas da versão).

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/). Os números sobem sozinhos pelo tipo do
commit ([Conventional Commits](https://www.conventionalcommits.org/pt-br/), hook em `.githooks/post-commit`):
`feat:` sobe o primeiro número (**2**.0.0), `fix:` o do meio (1.**1**.0) e `style:` o último (1.0.**1**); os outros
tipos (`docs:`, `chore:`, `refactor:`, `test:`…) não mudam a versão. No commit, o "Não lançado" vira a seção da versão
nova e o commit ganha a tag `vX.Y.Z`.

## [Não lançado]

## [3.0.0] - 2026-12-07

### Adicionado

- **Conversas do app do Claude no escritório.** O servidor MCP local `scripts/claude-app-mcp.mjs` (`npm run
  claude-app:install`) dá ao Claude do app (Chat e Cowork) a ferramenta `officeclaude_status`: a cada demanda o próprio
  Claude conta o que está fazendo (começou, mudou de tarefa, espera você, terminou) e um personagem da conta **Claude
  (app)** trabalha na sala do projeto. O status vai só para o OfficeClaude deste computador (127.0.0.1).

## [2.3.1] - 2026-12-07

### Adicionado

- **Moradores do escritório.** No painel **Escritório**, aba Salas, **Adicionar morador** (até 8, com nome escolhido
  ou sorteado): personagens que vivem no escritório mesmo sem sessões abertas, só para a vida social — jogam, conversam,
  tomam café e veem TV com a equipe. Não trabalham, não recebem demandas, não rendem moedas, não pagam contas, não
  aparecem na lista lateral e não entram no resumo da rede.

### Alterado

- **Repositório no GitHub.** O `package.json` aponta para `eduxlsx/OfficeClaude`, o que liga o aviso de versão nova
  (consulta só os lançamentos desse repositório).
- **Economia mais difícil.** Móveis 2,5x mais caros, salas novas e sala dupla mais caras (código 300, geral 250,
  redação 400, design 550, vídeo 800, sala dupla 1.000); o trabalho rende menos moedas (tarefa 6, pedido 2, subagente 4,
  primeiro uso do dia 10, +3 por dia seguido); as contas de energia e da copa custam cerca do dobro; vender um móvel
  devolve 35% do preço; o mau humor pode cortar o rendimento até 35%; cada parcela extra de um empréstimo acrescenta
  5%; os bônus de demanda concluída e de comemoração caíram (10 e 12) e a festa ficou mais cara (15).

## [2.3.0] - 2026-12-07

### Adicionado

- **X na lista lateral.** Com o mouse em cima, cada agente e cada sala da lista ganham um **X** que tira do escritório
  aquele agente (ou todos da sala), mesmo que ainda não esteja ocioso; ele volta quando a conversa fizer algo novo.

## [2.2.0] - 2026-12-07

### Adicionado

- **Limpar conversas paradas.** O app do Claude deixa o processo de cada conversa aberto, então cada conversa nova
  virava uma sala que não fechava. No painel **Escritório**, aba Salas, o botão **Limpar conversas paradas** tira do
  escritório os agentes ociosos (continua valendo depois de reiniciar); cada um volta sozinho quando a conversa dele
  trabalhar de novo ou precisar de você.

## [2.1.0] - 2026-12-07

### Corrigido

- O cartão **O escritório está vazio** ganhou um **X** para fechar sem ligar a demonstração; ele só volta depois que
  o escritório tiver alguém de novo.

## [2.0.0] - 2026-12-07

### Adicionado

- **O Gestor (você no escritório).** Na primeira abertura, a tela *Crie seu gestor* pede o seu nome, o nome do
  escritório e a aparência do boneco; tudo muda depois no painel do Gestor (botão do envelope). Ele trabalha na mesa e
  de tempos em tempos sai para um café, um lanche, para supervisionar quem está trabalhando ou para uma reunião rápida
  no quadro. Clicar nele abre o painel.
- **Sala do Gestor.** Uma sala fixa, que não recebe agentes. Mobília própria pelo Mobiliar, e uma categoria nova na
  Loja: mesa executiva, poltrona de couro, globo, estante de troféus, frigobar, aquário e quadro de arte.
- **E-mails de demanda.** Cada pedido real a um agente e cada **Nova demanda** do painel viram um e-mail formal do
  Gestor para o setor certo (código, vídeo, design, redação ou geral), com um envelope voando até quem recebe. Sem
  agente no setor, a demanda espera na caixa até alguém chegar. Há um **Correio** com filtros e a seção *E-mails do
  Gestor* na gaveta de cada agente. É tudo só no jogo: nada sai da máquina, o texto vem de um modelo local e o resumo
  da rede não muda.
- **Salas por tipo.** O escritório agora tem salas de código, vídeo, design, redação e uma geral, e cada agente vai
  sozinho para a sala do que está fazendo (editar um `.png` leva para o design, um `ffmpeg` para o vídeo, um `.md` para
  a redação). Dá para fixar um projeto numa sala. Três modos: **por tipo** (o novo padrão), **por projeto** (como
  antes) e **todos juntos** (uma sala grande só). Móveis novos para as salas: câmera no tripé, ring light, microfone,
  fundo verde, cavalete, mostruário de cores, mural de referências, estante alta, máquina de escrever, quadro de notas
  e rack de servidores.
- **Mobiliar o escritório.** O botão **Escritório** abre as salas (abrir, mudar o tipo, renomear, sala dupla, voltar
  ao padrão, remover) e a loja. No **Mobiliar**, uma planta em grade: escolha o móvel e clique para pôr, arraste para
  mover, `R` gira, `V` troca a cor, `Del` guarda. Antes de salvar, o escritório confere que toda mesa continua com
  passagem.
- **Nível e moedas do trabalho real.** Tarefas concluídas, pedidos, subagentes e dias seguidos de uso rendem XP e
  moedas (contados das estatísticas do dia, nunca em dobro). O nível libera tipos de sala, mais lotes no prédio, o modo
  todos juntos, a sala dupla e móveis; as moedas compram salas e móveis. O selo de nível e moedas fica embaixo do logo,
  e um aviso diz o que cada nível novo liberou. O nível (só o número real) também vai no resumo da rede.
- **Executáveis do Windows.** `OfficeClaude.exe` sobe o escritório sem precisar do Node instalado e abre o navegador;
  `OfficeClaude-IniciarComWindows.exe` faz o escritório subir sozinho, sem janela, ao entrar no Windows, e
  `OfficeClaude-RemoverInicio.exe` desfaz. Gere com `npm run build:exe` (saem em `release/`).
- **Versão pelo tipo do commit.** O hook `.githooks/post-commit` (ligue com `npm run githooks`) sobe a versão sozinho:
  `feat:` sobe o primeiro número, `fix:` o do meio e `style:` o último, passa o "Não lançado" para a versão nova e cria
  a tag.
- **Rede online própria**: colegas em qualquer lugar entram na mesma rede por um código de convite (`OC1-...`), sem
  servidor de terceiros. Painel Rede › aba **Online**: criar rede, entrar com código, copiar o código, gerar código novo
  (tira quem só tem o antigo) e sair; lista de membros com online/offline, nível e "direto" ou "via repasse"; estado da
  porta no roteador (UPnP, NAT-PMP, CGNAT, falhou) e um aviso honesto quando ninguém da rede é alcançável.
- A rede online é ponto a ponto entre as máquinas dos membros (porta TCP 4852, `OFFICECLAUDE_MESH_PORT`; `0` desliga):
  handshake X25519 + HKDF + AES-256-GCM com anti-replay, prova HMAC do segredo, backoff por IP, resumo assinado com
  ed25519 e validado pelo mesmo `parseNetSummary`. A porta é pedida ao próprio roteador por UPnP-IGD ou NAT-PMP
  (`OFFICECLAUDE_MESH_UPNP=0` não pede); IPv6 global é anunciado direto; quem não é alcançável é repassado por outro
  membro (TTL e deduplicação, até 8 vizinhos e 256 membros).
- O resumo da rede ganhou o **nível** do escritório (campo opcional `level`, 1 a 50), mostrado no painel Rede.
- **Escritório dos colegas ao vivo.** Na Visita, os personagens do colega aparecem com o nome atual, a função (código,
  vídeo, design, redação), a personalidade, o humor e o que estão fazendo agora (digitando, gravando vídeo, desenhando,
  escrevendo, lendo, testando, pensando, esperando, de pausa), atualizados a cada 2 s. A demanda, os títulos, os
  prompts, os caminhos e os arquivos continuam fora do resumo.
- **Visita vista pelo anfitrião.** Quem você visita vê o seu boneco, com o crachá de visitante, chegar pelo elevador,
  conhecer as salas que você abre e ir embora quando você sai, com o aviso "X está visitando o seu escritório".
  Funciona pela rede online (mensagem direta assinada) e pela rede local.
- **Banco e empréstimos entre colegas.** Aba **Banco** no painel do Escritório: peça moedas a um colega da rede online
  em até 6 parcelas (cada parcela extra acrescenta 3%); quem empresta escolhe os juros, de 15% a 40%, e aceita ou
  recusa; as moedas ficam guardadas até você confirmar. As parcelas são cobradas a cada 24 h, mesmo que o saldo fique
  negativo, e o extrato mostra cada lançamento.
- **Contas do escritório.** Energia que cresce com o tamanho do escritório (salas e móveis) e copa (café, água e
  lanches) por quem está trabalhando, cobradas a cada hora. Sem ninguém produzindo, a energia continua: é prejuízo. O
  saldo pode ficar negativo: aí a loja trava e dá para **vender** móveis do inventário (metade do preço) ou pedir um
  empréstimo.
- **Humor dos personagens.** Trabalho longo sem pausa, espera de permissão e falta de café derrubam o humor; pausa,
  tarefas concluídas e um escritório confortável levantam. Com a equipe de mau humor, as tarefas rendem menos moedas
  (até a metade), e os estressados reclamam. O humor aparece na gaveta do agente.
- **Sala de reuniões chique.** Uma sala fixa com mesa comprida, poltronas de couro, telão e quadro de arte. Agentes do
  mesmo projeto vão lá alinhar as ideias, e quem termina uma demanda vai apresentar o resultado.
- **Demanda concluída.** Quando o agente termina uma demanda, ele manda um e-mail ao Gestor com o resultado (filtro
  *Demandas concluídas* no Correio) e o escritório ganha um bônus de moedas.
- **Comemoração com sino.** Toda sala tem um sino: quando um projeto leva mais de 30 minutos, alguém toca, todos se
  levantam e comemoram com refrigerante, salgado e suco (a festa sai da copa e rende um bônus). Em trabalho longo, o
  Gestor passa para motivar a equipe.
- **Personagens mais vivos.** Frases de efeito quando se frustram com um erro e quando resolvem um bug, cumprimentos ao
  chegar e conversas sobre o trabalho de vez em quando.

## [1.0.0] - 2026-12-05

### Adicionado

- **Seu nome e o nome do seu escritório.** Na primeira abertura, a página pede **Seu nome** e **Nome do escritório**
  (1 a 40 caracteres), no lugar da conta do Habblaud World. Um id aleatório desta máquina fica em
  `~/.officeclaude/identity.json`. Para mudar depois: **Configurações › Identidade** ou o painel **Rede**. Só a página
  aberta pelo próprio computador edita.
- **Rede do OfficeClaude, sem servidor central.** Cada instalação publica um resumo só de leitura na porta 4849
  (`GET /api/net/office`) e acha os colegas da mesma rede por anúncio UDP (porta 4850); quem está em outra sub-rede ou
  VPN entra pela lista `OFFICECLAUDE_PEERS=host:porta,...`. O último resumo de cada colega fica guardado em
  `~/.officeclaude/peers.json`. `OFFICECLAUDE_NETWORK=0` desliga tudo; `OFFICECLAUDE_NETWORK_PORT` e
  `OFFICECLAUDE_DISCOVERY_PORT` trocam as portas.
- **Painel Rede e chip "N online".** O botão **Rede** na barra do topo lista você e os colegas: online ou offline (com
  "visto há"), escritório, salas e andares, agentes trabalhando, esperando e ociosos, tokens do dia e da semana, o uso de
  5 horas e da semana de cada conta e a versão. **Atualizar** consulta todos na hora.
- **Visitar o escritório de um colega.** O botão **Visitar** desenha o escritório do colega a partir do resumo dele:
  uma sala por andar (com nomes fictícios), os agentes no status de agora e você entrando pelo elevador como visitante
  (setas/WASD, clique, **E** no elevador, **Esc** volta). Colega offline aparece como no último resumo, de luzes
  apagadas.
- **Configurações › Rede:** a situação da porta de rede e da descoberta, o endereço desta máquina para quem usa
  `OFFICECLAUDE_PEERS` e o id curto.
- **Proteções da rede.** A porta 4849 só responde a `Host` que seja um IP ou um nome conhecido (o desta máquina, os de
  `OFFICECLAUDE_PEERS` e os de `OFFICECLAUDE_NETWORK_ALLOWED_HOSTS`), contra DNS rebinding; os outros recebem 403. O
  limite de requisições por IP conta só as duas rotas públicas, sobe para 600 por minuto e pode ser trocado em
  `OFFICECLAUDE_NETWORK_RATE_LIMIT`. Um anúncio UDP forjado não derruba mais a lista de colegas: ids novos são
  limitados por IP e por minuto, e um colega online só aceita anúncio e "saí" vindos do próprio IP. Ao reiniciar, os
  colegas do cache aparecem offline até responderem.
- **Docker:** o Compose publica a porta de rede 4849 (interface em `OFFICECLAUDE_NETWORK_BIND`). No container a
  descoberta automática fica desligada e os colegas vêm de `OFFICECLAUDE_PEERS`.
- Os instaladores (mod, hook de permissão, tap de statusline) usam só os nomes `officeclaude*` e nunca mexem no hook, no
  tap nem nos plugins do Habblaud instalado na mesma conta.

### Corrigido

- A placa da recepção e o logotipo em pixels da barra superior e da tela de abertura ainda diziam "Habblaud"; agora
  dizem **OfficeClaude** (a placa ficou um pouco mais larga, 74×16 px, para caber o nome).

### Removido

- **Habblaud World:** cadastro, login, desafio anti-robô, token do dispositivo, envio do prédio para
  `server.habblaud.com`, cidade, likes, carimbos e denúncias. O OfficeClaude não fala com nenhum servidor externo.
- A migração do nome antigo (`~/.codetown`, chaves `codetown:` do navegador).

## [0.1.0]

Ponto de partida do OfficeClaude: uma cópia do [Habblaud](https://github.com/marmottajr/habblaud) 1.0.6 (MIT, de Márcio
Junior) com todas as funções do escritório — salas por projeto, personagens ao vivo do Claude Code, do Codex, do Grok
Build e do OpenCode, várias contas do Claude Code com o uso de 5 horas e da semana, terminal, terminal interativo,
responder pedidos de permissão e mandar mensagens pelo escritório, timelapse, Meu dia, entregas, cidade dos projetos,
vida social, temas e acesso pelo celular.

- Nome, pasta de dados (`~/.officeclaude`), variáveis (`OFFICECLAUDE_*`) e mod (`officeclaude`, `officeclaude-permissoes`,
  `officeclaude-mensagens`) próprios, para conviver com um Habblaud instalado na mesma máquina.
- Portas próprias: 4848 (local), 4851 (celular com login), 4849 (rede) e 4850 (descoberta UDP).
- Sem `repository` no `package.json`: a verificação de versão nova no GitHub fica desligada.
