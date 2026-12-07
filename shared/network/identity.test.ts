import { describe, expect, it } from 'vitest';
import { isIdentityId, parseIdentityName } from './identity';
import { NET_LIMITS } from './types';

describe('parseIdentityName', () => {
  it('normaliza espaços e NFC', () => {
    expect(parseIdentityName('  Ana   Souza ')).toBe('Ana Souza');
    expect(parseIdentityName('Júlia')).toBe('Júlia');
  });
  it('recusa vazio, não-texto, longo demais e caracteres de controle/bidi', () => {
    expect(parseIdentityName('   ')).toBeNull();
    expect(parseIdentityName(42)).toBeNull();
    expect(parseIdentityName('a'.repeat(NET_LIMITS.nameMax + 1))).toBeNull();
    expect(parseIdentityName('a'.repeat(NET_LIMITS.nameMax))).toBe('a'.repeat(NET_LIMITS.nameMax));
    expect(parseIdentityName('ana\u0007')).toBeNull();
    expect(parseIdentityName('ana‮gpj')).toBeNull();
    expect(parseIdentityName('a​na')).toBeNull();
  });
});

describe('isIdentityId', () => {
  it('aceita 16 hex minúsculos', () => {
    expect(isIdentityId('0123456789abcdef')).toBe(true);
    expect(isIdentityId('0123456789ABCDEF')).toBe(false);
    expect(isIdentityId('abc')).toBe(false);
    expect(isIdentityId(undefined)).toBe(false);
  });
});
