// Ponto de entrada do OfficeClaude.exe (executável único do Node, ver scripts/build-exe.mjs).
//
//   OfficeClaude.exe                 -> sobe o servidor (ou acha o que já está no ar) e abre o navegador
//   OfficeClaude.exe --background    -> sobe o servidor sem janela (é o que o início com o Windows chama)
//   OfficeClaude-IniciarComWindows.exe / OfficeClaude-RemoverInicio.exe, quando são cópias deste exe (sem o csc do
//   .NET para compilar os auxiliares): a ação sai do nome do arquivo.
//
// A página e o package.json ficam ao lado do exe (dist/client e package.json), e o servidor acha a raiz por eles.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_VALUE = 'OfficeClaude';
const exe = process.execPath;
const dir = dirname(exe);
const args = process.argv.slice(1).filter((a) => a !== exe);
const port = Number(process.env.OFFICECLAUDE_PORT) || 4848;
const url = `http://localhost:${port}`;

function pause(msg: string): void {
  console.log(msg);
  // Deixa a janela do console aberta para a pessoa ler (cópias do exe abertas com dois cliques).
  spawnSync('cmd', ['/c', 'pause'], { stdio: 'inherit' });
}

function setStartup(on: boolean): void {
  const target = join(dir, 'OfficeClaude.exe');
  const r = on
    ? spawnSync('reg', ['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', `"${target}" --background`, '/f'], { encoding: 'utf8' })
    : spawnSync('reg', ['delete', RUN_KEY, '/v', RUN_VALUE, '/f'], { encoding: 'utf8' });
  if (on) pause(r.status === 0 ? `Pronto: o OfficeClaude vai iniciar junto com o Windows (${target}).` : `Não deu para gravar o início com o Windows: ${r.stderr}`);
  else pause(r.status === 0 ? 'Pronto: o OfficeClaude não inicia mais com o Windows.' : 'O OfficeClaude já não iniciava com o Windows.');
}

async function running(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/snapshot`, { signal: AbortSignal.timeout(1_000) });
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser(): void {
  spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function main(): Promise<void> {
  const name = basename(exe).toLowerCase();
  if (name.includes('iniciarcomwindows')) return setStartup(true);
  if (name.includes('removerinicio')) return setStartup(false);

  const background = args.includes('--background');
  const serving = args.includes('--serve');
  if (!serving && (await running())) {
    if (!background) openBrowser();
    return;
  }
  if (background && !serving) {
    // Relança sem janela, com o log num arquivo, e sai.
    const logDir = join(process.env.OFFICECLAUDE_DATA_DIR || join(homedir(), '.officeclaude'));
    mkdirSync(logDir, { recursive: true });
    const out = openSync(join(logDir, 'officeclaude.log'), 'a');
    spawn(exe, ['--serve'], { detached: true, stdio: ['ignore', out, out], windowsHide: true, cwd: dir }).unref();
    return;
  }
  await import('../../server/index');
  if (!background && !serving) {
    for (let i = 0; i < 40 && !(await running()); i++) await new Promise((r) => setTimeout(r, 250));
    openBrowser();
  }
}

void main();
