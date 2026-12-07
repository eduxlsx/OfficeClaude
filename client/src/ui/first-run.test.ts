// Tela de primeira abertura: quando abre sozinha e a validação dos campos (a mesma regra do servidor).
import { describe, expect, it } from 'vitest';
import { fieldError, needsFirstRun } from './first-run';

const local = { local: true, remote: false, network: true };

describe('needsFirstRun', () => {
  it('só com a identidade não escolhida e a página do próprio computador', () => {
    expect(needsFirstRun({ configured: false }, local)).toBe(true);
    expect(needsFirstRun({ configured: true }, local)).toBe(false);
    expect(needsFirstRun(undefined, local)).toBe(false);
    expect(needsFirstRun({ configured: false }, { ...local, network: false })).toBe(false);
    expect(needsFirstRun({ configured: false }, { local: true, remote: false })).toBe(false);
    expect(needsFirstRun({ configured: false }, { ...local, remote: true })).toBe(false);
    expect(needsFirstRun({ configured: false }, { ...local, local: false })).toBe(false);
  });
});

describe('fieldError', () => {
  it('vazio, longo demais e caractere de controle recusados; normal aceito', () => {
    expect(fieldError('')).toBe('Preencha este campo.');
    expect(fieldError('   ')).toBe('Preencha este campo.');
    expect(fieldError('a'.repeat(41))).toMatch(/de 1 a 40 caracteres/);
    expect(fieldError('Ana‮evil')).toMatch(/caracteres de controle/);
    expect(fieldError('Ana Souza')).toBeNull();
    expect(fieldError('a'.repeat(40))).toBeNull();
  });
});
