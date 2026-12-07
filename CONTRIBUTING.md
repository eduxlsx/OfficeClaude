# Como contribuir

Obrigado por querer contribuir com o OfficeClaude! Relatos de bugs, ideias e melhorias são bem-vindos.

## Antes de começar

- Para bugs e ideias, procure nas issues do repositório do OfficeClaude se o assunto já foi registrado.
- Para relatar uma vulnerabilidade, veja o [SECURITY.md](SECURITY.md); não abra
  issue pública.
- Para mudanças maiores ou que alterem o comportamento do OfficeClaude, abra uma issue para conversar sobre a proposta antes de implementar.
- Prefira mudanças pequenas e focadas. Se a alteração muda o que aparece ou acontece no escritório, descreva esse comportamento no pull request.

## Preparar o ambiente

O OfficeClaude requer Node.js 22.12 ou mais recente e npm. Depois de clonar o repositório:

```sh
npm install
npm run dev
```

O escritório de desenvolvimento fica em <http://localhost:4848>.

Ligue também o hook de versão (uma vez por clone):

```sh
npm run githooks
```

## Commits e versão

Os commits seguem os [Conventional Commits](https://www.conventionalcommits.org/pt-br/), e o hook
`.githooks/post-commit` sobe a versão sozinho pelo tipo:

| Tipo | Exemplo | Versão |
| --- | --- | --- |
| `feat:` | `feat: salas de vídeo` | 1.4.2 → **2**.0.0 |
| `fix:` | `fix: placa da recepção` | 1.4.2 → 1.**5**.0 |
| `style:` | `style: cor do tapete` | 1.4.2 → 1.4.**3** |
| outros (`docs:`, `chore:`, `refactor:`, `test:`…) | `docs: README` | sem mudança |

Quando sobe, o hook grava a versão nova no `package.json`, `package-lock.json`, marketplace e plugins do mod, passa o
**Não lançado** do `CHANGELOG.md` para a seção da versão, emenda o commit e cria a tag `vX.Y.Z`. Para ver o que um
assunto daria sem gravar nada: `npm run version:next -- "feat: x"`.

## Textos e traduções

O OfficeClaude tem interface em português, inglês, espanhol e francês. O português é a língua de origem:

- Todo texto que aparece para quem usa (interface, erros, logs, scripts de instalação) é escrito em português dentro
  de `tr()` (`shared/i18n.ts`). Valores entram por lacunas numeradas: `tr('Lendo {0}', [arquivo])`, nunca uma
  template string dentro do `tr()`.
- A chave da tradução é o próprio texto em português: mudar o texto muda a chave. Atualize as traduções dele em
  `shared/locales/` (`en.ts`, `es.ts`, `fr.ts`) ou deixe sem: um texto sem tradução aparece em português.
- `npm run i18n:check` lista os textos sem tradução e as traduções que sobraram.

## Verificar uma mudança

Antes de abrir o pull request, rode:

```sh
npm run typecheck
npm test
npm run build
```

Se a mudança alterar um plugin do Claude Code, valide também o plugin afetado:

```sh
claude plugin validate mod/officeclaude
claude plugin test mod/officeclaude
```

Use o caminho do plugin alterado (`mod/officeclaude-permissoes` ou `mod/officeclaude-mensagens`) quando for o caso.

## Abrir um pull request

- Use um título claro e explique o problema, a mudança e como ela foi verificada.
- Referencie a issue relacionada, se houver.
- Para mudanças visuais, inclua uma captura de tela ou um GIF, se ajudar a mostrar o resultado. Faça as capturas no
  modo demonstração (`?mock=1` na URL ou `npm run demo`), que mostra só agentes fictícios.
- Atualize a seção **Não lançado** do `CHANGELOG.md` quando a mudança trouxer algo visível para quem usa o OfficeClaude.
- PRs que tocam a rede (`shared/network/`, `server/network/`) explicam o que muda no resumo que sai do computador, e a
  revisão confere a seção **Rede do OfficeClaude** do README contra o código: só números reais, nunca caminhos, nomes de
  pasta ou sala, títulos, prompts, e-mails, ids locais nem nomes editados. O OfficeClaude não fala com servidor externo.
- Não inclua dados pessoais, credenciais ou conteúdo privado de sessões em capturas, exemplos ou logs.

Se algo não estiver claro, pergunte na issue relacionada antes de seguir por uma direção que possa mudar o comportamento do projeto.
