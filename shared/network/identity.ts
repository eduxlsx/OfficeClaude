// CONTRATO: validação do nome da pessoa e do nome do escritório (PLANO.md, seção 4). Pura: usada pelo servidor
// (PUT /api/net/identity, validação de anúncios/resumos de pares) e pela página (tela de primeira abertura e
// Configurações), para as duas recusarem o mesmo texto.
import { NET_LIMITS } from './types';

// Controles C0/C1, bidi (U+200E/F, U+202A-202E, U+2066-2069) e zero-width que embaralham a exibição.
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/;

/** Nome normalizado (NFC, espaços colapsados, trim) ou null se vazio, longo demais ou com caractere proibido. */
export function parseIdentityName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  const len = [...name].length;
  if (len < NET_LIMITS.nameMin || len > NET_LIMITS.nameMax || FORBIDDEN.test(name)) return null;
  return name;
}

/** Id de identidade válido: 16 hex minúsculos. */
export function isIdentityId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[0-9a-f]{16}$/.test(raw);
}
