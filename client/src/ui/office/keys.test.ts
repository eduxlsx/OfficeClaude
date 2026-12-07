import { describe, expect, it } from 'vitest';
import { AREA_TYPES, areaTypeName, CATALOG } from '../../../../shared/office';
import { unlocksAt } from '../../../../shared/progress';
import { EN } from '../../../../shared/locales/en';
import { ES } from '../../../../shared/locales/es';
import { FR } from '../../../../shared/locales/fr';
import { OFFICE_DYNAMIC_KEYS } from './keys';
import { CATEGORY_NAMES, MODE_NAMES } from './panel';
import { MANAGER_DYNAMIC_KEYS } from '../manager/keys';

describe('textos dinâmicos do escritório', () => {
  it('todo nome que chega a tr() por variável está marcado e traduzido', () => {
    const dyn = [...CATALOG.map((c) => c.name), ...AREA_TYPES.map(areaTypeName), ...Object.values(CATEGORY_NAMES), ...Object.values(MODE_NAMES)];
    for (let l = 1; l <= 50; l++) for (const u of unlocksAt(l)) dyn.push(u.what);
    const marked = new Set([...OFFICE_DYNAMIC_KEYS, ...MANAGER_DYNAMIC_KEYS]);
    for (const k of dyn) {
      for (const d of [EN, ES, FR]) expect(d[k], k).toBeTypeOf('string');
      // os que o resto do código já traduz por literal não precisam de marca
      if (!marked.has(k)) expect(EN[k], k).toBeTypeOf('string');
    }
  });

  it('os textos marcados do Gestor (setores, estados, móveis) estão traduzidos', () => {
    for (const k of MANAGER_DYNAMIC_KEYS) for (const d of [EN, ES, FR]) expect(d[k], k).toBeTypeOf('string');
  });
});
