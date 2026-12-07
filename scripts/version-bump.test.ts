import { describe, expect, it } from 'vitest';
import { bumpFor, commitType, releaseChangelog, setJsonVersion } from './version-bump.mjs';

describe('version-bump', () => {
  it('feat sobe o 1º número, fix o 2º e style o 3º', () => {
    expect(bumpFor('feat: salas por tipo', '1.4.2')).toBe('2.0.0');
    expect(bumpFor('fix: placa da recepção', '1.4.2')).toBe('1.5.0');
    expect(bumpFor('style: cor do tapete', '1.4.2')).toBe('1.4.3');
  });

  it('aceita escopo e "!"; outros tipos e assuntos fora do padrão não mudam a versão', () => {
    expect(bumpFor('feat(rede)!: código de convite', '1.0.0')).toBe('2.0.0');
    expect(bumpFor('FIX(ui): x', '1.0.0')).toBe('1.1.0');
    for (const s of ['docs: README', 'chore: deps', 'refactor: x', 'test: y', 'Atualiza tudo', 'feat:', ''])
      expect(bumpFor(s, '1.0.0')).toBeUndefined();
    expect(commitType('style(css): z')).toBe('style');
  });

  it('recusa versão inválida', () => {
    expect(() => bumpFor('feat: x', '1.0')).toThrow();
  });

  it('troca só a versão de topo do JSON e a raiz do package-lock', () => {
    const pkg = '{\n  "name": "officeclaude",\n  "version": "1.0.0",\n  "deps": { "a": { "version": "9.9.9" } }\n}\n';
    expect(setJsonVersion('package.json', pkg, '2.0.0')).toContain('"version": "2.0.0"');
    expect(setJsonVersion('package.json', pkg, '2.0.0')).toContain('"version": "9.9.9"');
    const lock = JSON.stringify({ version: '1.0.0', packages: { '': { version: '1.0.0' }, 'node_modules/x': { version: '3.0.0' } } });
    const out = JSON.parse(setJsonVersion('package-lock.json', lock, '1.1.0'));
    expect(out.version).toBe('1.1.0');
    expect(out.packages[''].version).toBe('1.1.0');
    expect(out.packages['node_modules/x'].version).toBe('3.0.0');
  });

  it('passa o "Não lançado" para a versão nova e deixa um vazio no topo', () => {
    const cl = '# Novidades\n\n## [Não lançado]\n\n### Adicionado\n\n- Algo.\n\n## [1.0.0] - 2026-12-05\n';
    const out = releaseChangelog(cl, '2.0.0', '2026-12-06');
    expect(out).toContain('## [Não lançado]\n\n## [2.0.0] - 2026-12-06\n\n### Adicionado');
    expect(releaseChangelog('# sem seção\n', '2.0.0', 'x')).toBe('# sem seção\n');
  });
});
