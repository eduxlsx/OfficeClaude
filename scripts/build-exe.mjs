// Gera os executáveis do Windows em release/OfficeClaude/ (rode antes `npm run build`, ou use `npm run build:exe`):
//   OfficeClaude.exe                    servidor + página, sem precisar do Node instalado (executável único do Node)
//   OfficeClaude-IniciarComWindows.exe  liga o início junto com o Windows (registro do usuário, sem administrador)
//   OfficeClaude-RemoverInicio.exe      desliga
// e um release/OfficeClaude-<versão>-windows.zip para anexar à release do GitHub.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'release', 'OfficeClaude');
const WORK = join(ROOT, 'release', '.work');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

if (process.platform !== 'win32') throw new Error('build:exe gera executáveis do Windows: rode no Windows.');
if (!existsSync(join(ROOT, 'dist', 'client', 'index.html'))) throw new Error('falta dist/client: rode npm run build antes.');

rmSync(join(ROOT, 'release'), { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(WORK, { recursive: true });

// 1. Servidor + launcher num único arquivo ESM (o servidor usa await de topo; o executável roda como módulo).
//    import.meta.url aponta para <pasta do exe>/dist/server/index.js, e o servidor acha a raiz (package.json) dali.
const bundle = join(WORK, 'officeclaude.mjs');
await build({
  entryPoints: [join(ROOT, 'scripts', 'win', 'launcher.ts')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // Opcionais (terminal interativo) e só do modo dev: ficam de fora; o servidor já funciona sem eles.
  external: ['vite', 'node-pty', '@xterm/headless', '@xterm/addon-serialize'],
  define: { 'import.meta.url': '__ocMetaUrl' },
  banner: {
    js: [
      "import { pathToFileURL as __ocUrl } from 'node:url';",
      "import { dirname as __ocDir, join as __ocJoin } from 'node:path';",
      "import { createRequire as __ocReq } from 'node:module';",
      "const require = __ocReq(__ocJoin(__ocDir(process.execPath), 'dist', 'server', 'index.js'));",
      "const __ocMetaUrl = __ocUrl(__ocJoin(__ocDir(process.execPath), 'dist', 'server', 'index.js')).href;",
    ].join('\n'),
  },
  logLevel: 'warning',
});

// 2. Executável único.
const exe = join(OUT, 'OfficeClaude.exe');
const seaConfig = join(WORK, 'sea-config.json');
writeFileSync(seaConfig, JSON.stringify({ main: bundle, mainFormat: 'module', output: exe, disableExperimentalSEAWarning: true, useCodeCache: false }, null, 2));
execFileSync(process.execPath, ['--build-sea', seaConfig], { stdio: 'inherit' });

// 3. Página e package.json mínimo (é por ele que o servidor acha a raiz e a versão).
cpSync(join(ROOT, 'dist', 'client'), join(OUT, 'dist', 'client'), { recursive: true });
writeFileSync(join(OUT, 'package.json'), JSON.stringify({ name: 'officeclaude', version: pkg.version, private: true, license: pkg.license }, null, 2) + '\n');
copyFileSync(join(ROOT, 'LICENSE'), join(OUT, 'LICENSE'));

// 4. Auxiliares do início com o Windows: C# com o csc do .NET Framework (vem no Windows); sem ele, cópias do exe.
const csc = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const helpers = [
  ['OfficeClaude-IniciarComWindows.exe', ['/define:LIGAR']],
  ['OfficeClaude-RemoverInicio.exe', []],
];
for (const [name, defs] of helpers) {
  const target = join(OUT, name);
  if (existsSync(csc)) {
    execFileSync(csc, ['/nologo', '/target:winexe', '/optimize+', ...defs, `/out:${target}`, join(ROOT, 'scripts', 'win', 'startup.cs')], { stdio: 'inherit' });
  } else {
    copyFileSync(exe, target);
  }
}

// 5. Zip para a release (Compress-Archive do PowerShell).
const zip = join(ROOT, 'release', `OfficeClaude-${pkg.version}-windows.zip`);
execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${OUT}' -DestinationPath '${zip}' -Force`], { stdio: 'inherit' });
rmSync(WORK, { recursive: true, force: true });
console.log(`\nPronto: ${OUT}\n       ${zip}`);
