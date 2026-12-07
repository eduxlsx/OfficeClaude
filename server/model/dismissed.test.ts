import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { DismissedStore } from './dismissed';
import { NameStore } from './names';
import { Office } from './office';

function makeOffice(dismissed: DismissedStore) {
  let clock = 1_000_000;
  const office = new Office({
    names: new NameStore(null),
    dismissed,
    version: 't',
    startedAt: clock,
    accounts: () => [],
    sources: () => [],
    accountName: () => undefined,
    now: () => clock,
  });
  return { office, now: () => clock };
}

describe('Limpar conversas paradas', () => {
  it('tira só os ociosos, guarda no disco e traz de volta quando a conversa trabalha', () => {
    const { dir, cleanup } = tempDir();
    const file = join(dir, 'dismissed.json');
    const { office, now } = makeOffice(new DismissedStore(file));
    office.addMain({ id: 'acc:1', account: 'acc', sessionId: 's1', cwd: '/p/a', role: 'x', startedAt: now(), status: 'idle' });
    office.addMain({ id: 'acc:2', account: 'acc', sessionId: 's2', cwd: '/p/b', role: 'x', startedAt: now(), status: 'working' });
    expect(office.commit().snapshot.rooms).toHaveLength(2);

    expect(office.dismissIdle()).toBe(1);
    expect(office.has('acc:1')).toBe(false);
    expect(office.has('acc:2')).toBe(true);
    expect(office.commit().snapshot.rooms.map((r) => r.id)).toEqual(['/p/b']);
    // o watcher continua mandando "ocioso": fica fora
    office.setStatus('acc:1', 'idle');
    expect(office.has('acc:1')).toBe(false);

    // reiniciou: a mesma sessão ociosa não volta
    const again = makeOffice(new DismissedStore(file));
    again.office.addMain({ id: 'acc:1', account: 'acc', sessionId: 's1', cwd: '/p/a', role: 'x', startedAt: again.now(), status: 'idle' });
    expect(again.office.has('acc:1')).toBe(false);
    expect(again.office.dismissedCount()).toBe(1);

    // voltou a trabalhar: entra de novo
    expect(office.dismissedCount()).toBe(1);
    office.setStatus('acc:1', 'working');
    expect(office.get('acc:1')?.status).toBe('working');
    expect(office.dismissedCount()).toBe(0);
    expect(new DismissedStore(file).has('acc:1')).toBe(false);
    cleanup();
  });

  it('sessão dispensada que fecha some da lista', () => {
    const store = new DismissedStore();
    const { office, now } = makeOffice(store);
    office.addMain({ id: 'acc:1', account: 'acc', sessionId: 's1', cwd: '/p/a', role: 'x', startedAt: now(), status: 'idle' });
    office.dismissIdle();
    office.closeMain('acc:1');
    expect(office.dismissedCount()).toBe(0);
    expect(store.has('acc:1')).toBe(false);
  });
});
