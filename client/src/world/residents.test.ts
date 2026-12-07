import { describe, expect, it } from 'vitest';
import { defaultOffice } from '../../../shared/office';
import type { OfficeSnapshot } from '../../../shared/types';
import { isResident, withResidents } from './residents';

describe('moradores', () => {
  it('viram agentes ociosos só no mundo, na sala geral (ou na primeira de trabalho)', () => {
    const office = { ...defaultOffice(), residents: [{ id: 'r_0000abcd', name: 'Zeca', look: 'm' as const, seed: 7, since: 1 }] };
    const snap = {
      rev: 1,
      serverTime: 1,
      rooms: [
        { id: 'area:amanager', name: 'Gestor', path: '', slot: -1, seed: 1, createdAt: 0, area: office.manager },
        { id: 'area:acode', name: 'Código', path: '', slot: 0, seed: 2, createdAt: 0, area: office.areas[0] },
      ],
      agents: [],
      accounts: [],
      meta: { office },
    } as unknown as OfficeSnapshot;
    const out = withResidents(snap);
    expect(out.agents).toHaveLength(1);
    expect(out.agents[0]).toMatchObject({ name: 'Zeca', status: 'idle', roomId: 'area:acode', kind: 'main' });
    expect(isResident(out.agents[0].id)).toBe(true);
    // o "ocioso desde" volta a zero a cada ciclo de 30 min: nunca há mais de 30 min, então o morador não cochila para sempre
    for (const now of [5 * 60_000, 47 * 60_000, 3 * 3_600_000 + 1]) {
      const since = withResidents(snap, now).agents[0].statusSince;
      expect(now - since).toBeGreaterThanOrEqual(0);
      expect(now - since).toBeLessThan(30 * 60_000);
    }
    // sem moradores, o snapshot passa igual
    const plain = { ...snap, meta: { office: defaultOffice() } } as unknown as OfficeSnapshot;
    expect(withResidents(plain)).toBe(plain);
  });
});
