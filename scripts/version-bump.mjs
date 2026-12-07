// Sobe a versão do OfficeClaude pelo tipo do commit (Conventional Commits), no esquema do projeto:
//   feat:  -> X+1.0.0   (1º número)
//   fix:   -> X.Y+1.0   (2º número)
//   style: -> X.Y.Z+1   (3º número)
//   outros tipos (docs, chore, refactor, test, ...) não mudam a versão.
//
// Uso (o hook .githooks/post-commit chama assim):
//   node scripts/version-bump.mjs --commit   -> lê o assunto do HEAD, grava a versão nova nos arquivos, passa o
//                                              "Não lançado" do CHANGELOG para a versão nova, emenda o commit e cria
//                                              a tag vX.Y.Z
//   node scripts/version-bump.mjs "feat: x"  -> só mostra a versão que esse assunto daria (não grava nada)
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Arquivos com a versão do produto (o mod e o marketplace andam junto com o package.json). */
export const VERSION_FILES = [
  'package.json',
  'package-lock.json',
  '.claude-plugin/marketplace.json',
  'mod/officeclaude/.claude-plugin/plugin.json',
  'mod/officeclaude-permissoes/.claude-plugin/plugin.json',
  'mod/officeclaude-mensagens/.claude-plugin/plugin.json',
];

const SUBJECT = /^(\w+)(?:\([^)]*\))?!?:\s*\S/;

/** Tipo do commit ("feat", "fix", ...) ou undefined se o assunto não segue o padrão. */
export function commitType(subject) {
  const m = SUBJECT.exec(String(subject ?? '').trim());
  return m ? m[1].toLowerCase() : undefined;
}

/** Versão nova para o assunto, ou undefined quando o tipo não muda a versão. */
export function bumpFor(subject, version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  if (!m) throw new Error(`versão inválida: ${version}`);
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  switch (commitType(subject)) {
    case 'feat':
      return `${maj + 1}.0.0`;
    case 'fix':
      return `${maj}.${min + 1}.0`;
    case 'style':
      return `${maj}.${min}.${pat + 1}`;
    default:
      return undefined;
  }
}

/** Troca a versão do produto num JSON (no package-lock, só a raiz e o pacote ""), mantendo a formatação. */
export function setJsonVersion(file, text, version) {
  if (file.endsWith('package-lock.json')) {
    const data = JSON.parse(text);
    data.version = version;
    if (data.packages?.['']) data.packages[''].version = version;
    return JSON.stringify(data, null, 2) + '\n';
  }
  // Só o primeiro "version" de topo (os plugins do marketplace não têm versão própria).
  return text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`);
}

/** Passa o conteúdo de "## [Não lançado]" para "## [versão] - data", deixando um "Não lançado" vazio no topo. */
export function releaseChangelog(text, version, date) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const head = /^## \[Não lançado\][^\r\n]*$/m;
  if (!head.test(text)) return text;
  return text.replace(head, `## [Não lançado]${nl}${nl}## [${version}] - ${date}`);
}

function git(args, opts = {}) {
  return (execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', ...opts }) ?? '').trim();
}

function commitMode() {
  if (process.env.OFFICECLAUDE_BUMPING === '1') return; // a emenda abaixo dispara o hook de novo
  // Commit raiz: é a base 1.0.0, nunca sobe.
  try {
    git(['rev-parse', '--verify', '--quiet', 'HEAD~1'], { stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return;
  }
  const subject = git(['log', '-1', '--format=%s']);
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const next = bumpFor(subject, pkg.version);
  if (!next) return;
  const written = [];
  for (const f of VERSION_FILES) {
    const path = join(ROOT, f);
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    writeFileSync(path, setJsonVersion(f, text, next));
    written.push(f);
  }
  const cl = join(ROOT, 'CHANGELOG.md');
  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(cl, releaseChangelog(readFileSync(cl, 'utf8'), next, date));
  git(['add', ...written, 'CHANGELOG.md']);
  git(['commit', '--amend', '--no-edit', '--no-verify'], { env: { ...process.env, OFFICECLAUDE_BUMPING: '1' }, stdio: 'ignore' });
  git(['tag', `v${next}`]);
  console.log(`OfficeClaude: versão ${pkg.version} -> ${next} (tag v${next})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = process.argv[2];
  if (arg === '--commit') commitMode();
  else if (arg) {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    console.log(bumpFor(arg, pkg.version) ?? `${pkg.version} (sem mudança)`);
  } else {
    console.log('uso: node scripts/version-bump.mjs --commit | "<assunto do commit>"');
  }
}
