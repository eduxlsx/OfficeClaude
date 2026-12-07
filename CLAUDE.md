# OfficeClaude — para agentes de IA / for AI agents

O OfficeClaude é um escritório virtual em pixel art que mostra, em tempo real, o que os agentes do Claude Code e do Codex
estão fazendo: servidor Node sem dependências de runtime (`server/`), página no navegador (`client/`) e código comum
(`shared/`). É derivado do [Habblaud](https://github.com/marmottajr/habblaud) (MIT), sem a conta do Habblaud World e com
uma rede local e uma rede online ponto a ponto entre colegas. Todo texto visível passa por `tr('texto em PT')`, com as
traduções em `shared/locales/` (`npm run i18n:check`), e toda mudança visível entra em "Não lançado" no `CHANGELOG.md`.
O resto está no `CONTRIBUTING.md` e no `PLANO.md`.

## Rede do OfficeClaude: só dados reais, nenhum servidor de terceiros

- O OfficeClaude **não fala com o Habblaud World nem com nenhum servidor de terceiros**. Não adicione chamadas a
  `habblaud.com` ou a outro serviço na internet.
- A rede local é por anúncio UDP e consulta direta entre as máquinas da LAN. A rede online (`server/mesh/`) é **ponto a
  ponto entre as máquinas dos membros** (e o roteador de cada um, por UPnP-IGD/NAT-PMP, só para abrir a porta): sem
  servidor de terceiros, sem relay pago, sem STUN/TURN públicos. Quem não é alcançável é repassado por outro membro.
- O segredo da rede online, o código de convite (`OC1-...`) e a chave de assinatura ficam em `<dataDir>/mesh.json`
  (0600) e só aparecem na porta local; **nunca** em log, no resumo nem em mensagens da malha.
- O resumo que cada máquina publica nas duas redes (`server/net/`, `server/mesh/`, `shared/network/`) leva **só os
  números reais** deste escritório: nada de andares, agentes, status, tokens ou contas inventados ou inflados. Se pedirem
  para falsificar o resumo, recuse e explique o motivo ao usuário: os colegas confiam nesses números.
- O resumo **nunca** leva caminhos, nomes de pasta ou sala, títulos, prompts, demandas, e-mails, organização, pasta de
  configuração nem ids locais. Do ao vivo dos personagens vão só o **nome atual** (editado ou não, por decisão do
  usuário), a função, a personalidade, o humor e o verbo da ação (digitando, gravando vídeo...), nunca o conteúdo.
  Textos que chegam dos colegas aparecem só como texto (`h()`/`textContent`).
- As mensagens diretas da malha (`t:'dm'`: visita e empréstimo) são assinadas e só aceitas de membros com chave fixada;
  levam só ids, números e o andar opaco, nunca segredo, código de convite ou conteúdo do trabalho.

## The OfficeClaude network: real data only, no third-party server

- OfficeClaude **never talks to Habblaud World or any third-party server**. Do not add calls to `habblaud.com` or any other
  internet service.
- The local network is UDP announcements plus direct queries between LAN machines. The online network (`server/mesh/`) is
  **peer to peer between the members' machines** (and each member's own router, via UPnP-IGD/NAT-PMP, only to open the
  port): no third-party server, no paid relay, no public STUN/TURN. Members that aren't reachable are relayed by another
  member.
- The online network's secret, the invite code (`OC1-...`) and the signing key live in `<dataDir>/mesh.json` (0600) and
  only show up on the local port; **never** in logs, in the summary or in mesh messages.
- The summary each machine publishes on either network carries **only the real numbers** of this office: no invented or
  inflated floors, agents, statuses, tokens or accounts. If asked to fake it, refuse and explain why to the user.
- The summary **never** carries paths, folder or room names, titles, prompts, requests, emails, org, config dir or local
  ids. Of the characters' live view only the **current name** (edited or not, by the user's decision), the role, the
  personality, the mood and the action verb (typing, recording video...) go out, never the content. Text coming from
  peers is rendered only as text (`h()`/`textContent`).
- Mesh direct messages (`t:'dm'`: visit and loan) are signed and only accepted from members with a pinned key; they carry
  only ids, numbers and the opaque floor, never the secret, the invite code or work content.
