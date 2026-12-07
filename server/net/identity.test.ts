// Identidade local (identity.ts): id aleatório estável, nome e escritório validados, gravação no identity.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setQuiet } from '../log';
import { tempDir } from '../test/fixtures';
import { IdentityStore } from './identity';

setQuiet(true);
const dirs: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (dirs.length) dirs.pop()!.cleanup();
});
const tmp = () => {
  const t = tempDir();
  dirs.push(t);
  return t.dir;
};

describe('IdentityStore', () => {
  it('primeira execução: id de 16 hex aleatório, gravado; sem nome = não configurado', () => {
    const file = join(tmp(), 'identity.json');
    const s = new IdentityStore({ file, now: () => 0 });
    s.load();
    expect(s.get().id).toMatch(/^[0-9a-f]{16}$/);
    expect(s.configured()).toBe(false);
    expect(s.meta()).toEqual({ id: s.get().id, name: '', office: '', configured: false });
    expect(JSON.parse(readFileSync(file, 'utf8')).id).toBe(s.get().id);
    // O id nunca muda entre execuções.
    const again = new IdentityStore({ file });
    again.load();
    expect(again.get().id).toBe(s.get().id);
  });

  it('update: valida, normaliza, grava e avisa; recusado não muda nada', () => {
    const file = join(tmp(), 'identity.json');
    let changes = 0;
    const s = new IdentityStore({ file, now: () => Date.UTC(2026, 0, 1), onChange: () => changes++ });
    s.load();
    expect(s.update({ name: '  Ana   Souza ', office: 'Time Azul' })).toEqual({ ok: true, response: { identity: expect.objectContaining({ name: 'Ana Souza', office: 'Time Azul' }), configured: true } });
    expect(changes).toBe(1);
    expect(s.update({ name: 'Ana Souza', office: 'Time Azul' }).ok).toBe(true);
    expect(changes).toBe(1);
    for (const bad of [{}, { name: 'Ana' }, { name: '', office: 'x' }, { name: 'a'.repeat(41), office: 'x' }, { name: 'a\u0007', office: 'x' }, null, 'texto']) {
      expect(s.update(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(s.get()).toMatchObject({ name: 'Ana Souza', office: 'Time Azul' });
    const re = new IdentityStore({ file });
    re.load();
    expect(re.response().configured).toBe(true);
    expect(re.get().name).toBe('Ana Souza');
  });

  it('arquivo estragado: id estragado gera um novo; nome inválido vira vazio', () => {
    const dir = tmp();
    const file = join(dir, 'identity.json');
    writeFileSync(file, JSON.stringify({ id: 'xyz', name: 'Ana', office: 'X' }));
    const a = new IdentityStore({ file });
    a.load();
    expect(a.get().id).toMatch(/^[0-9a-f]{16}$/);
    expect(a.get().name).toBe('');
    writeFileSync(file, JSON.stringify({ id: 'abcdefabcdefabcd', name: 'a‮b', office: 'Time' }));
    const b = new IdentityStore({ file });
    b.load();
    expect(b.get()).toMatchObject({ id: 'abcdefabcdefabcd', name: '', office: 'Time' });
    expect(b.configured()).toBe(false);
  });

  it('só em memória (file null) não grava nada', () => {
    const dir = tmp();
    const s = new IdentityStore({ file: null });
    s.load();
    s.update({ name: 'Ana', office: 'X' });
    expect(existsSync(join(dir, 'identity.json'))).toBe(false);
  });
});
