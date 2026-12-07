// Criptografia da rede online, só com node:crypto.
//
// Handshake (conn.ts), com o segredo da rede S (32 bytes, do código de convite):
//   1. quem liga  -> MAGIC | nonceI (32) | pubI (X25519 efêmera, 32)
//   2. quem ouve  -> MAGIC | nonceR (32) | pubR (32) | provaR
//   3. quem liga  -> provaI
//   transcrição T = sha256(MAGIC | nonceI | pubI | nonceR | pubR)
//   prova(role)   = HMAC-SHA256(S, "<role>:" + hex(T)) (o padrão de server/codex/key.ts: role separa os dois lados)
//   chaves        = HKDF-SHA256(ikm = S | ECDH(efêmeras), salt = T, info = "officeclaude-mesh-v1") -> 64 bytes,
//                   os 32 primeiros cifram quem ligou -> quem ouviu, os outros 32 o sentido contrário.
// Sem o segredo não há prova válida nem chave certa. As chaves efêmeras dão sigilo futuro.
//
// Depois do handshake cada quadro é AES-256-GCM com contador de 64 bits por direção: o nonce é o contador, que vai em
// claro no início do quadro e também entra como dado autenticado. Quem recebe exige exatamente o próximo contador:
// quadro repetido, fora de ordem ou alterado derruba a conexão (anti-replay).
//
// Assinaturas: cada escritório tem um par ed25519 (store.ts) e assina o próprio cartão e os próprios resumos, para
// um membro que repassa não conseguir forjar o de outro.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  sign as edSign,
  timingSafeEqual,
  verify as edVerify,
  type KeyObject,
} from 'node:crypto';

export const MAGIC = Buffer.from('OCM1', 'ascii');
export const NONCE_BYTES = 32;
export const PUB_BYTES = 32;
export const PROOF_BYTES = 32;
const INFO = Buffer.from('officeclaude-mesh-v1', 'ascii');
const TAG_BYTES = 16;
const COUNTER_BYTES = 8;

export interface X25519Pair {
  privateKey: KeyObject;
  publicRaw: Buffer;
}

export function x25519Pair(): X25519Pair {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string };
  return { privateKey, publicRaw: Buffer.from(jwk.x ?? '', 'base64url') };
}

/** ECDH com a chave pública crua do outro lado. null se a chave for inválida ou de ordem baixa (segredo todo zero). */
export function x25519Shared(priv: KeyObject, peerPub: Buffer): Buffer | null {
  if (peerPub.length !== PUB_BYTES) return null;
  try {
    const pub = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: peerPub.toString('base64url') }, format: 'jwk' });
    const shared = diffieHellman({ privateKey: priv, publicKey: pub });
    return shared.every((b) => b === 0) ? null : shared;
  } catch {
    return null;
  }
}

export function transcriptOf(nonceI: Buffer, pubI: Buffer, nonceR: Buffer, pubR: Buffer): Buffer {
  return createHash('sha256').update(MAGIC).update(nonceI).update(pubI).update(nonceR).update(pubR).digest();
}

export type HandshakeRole = 'initiator' | 'responder';

/** HMAC-SHA256(segredo, "<role>:<hex(T)>"). */
export function handshakeProof(secret: Buffer, role: HandshakeRole, transcript: Buffer): Buffer {
  return createHmac('sha256', secret).update(`${role}:${transcript.toString('hex')}`).digest();
}

/** Compara a prova recebida em tempo constante. */
export function checkProof(secret: Buffer, role: HandshakeRole, transcript: Buffer, proof: Buffer): boolean {
  if (proof.length !== PROOF_BYTES) return false;
  return timingSafeEqual(handshakeProof(secret, role, transcript), proof);
}

export function deriveKeys(secret: Buffer, shared: Buffer, transcript: Buffer): { i2r: Buffer; r2i: Buffer } {
  const okm = Buffer.from(hkdfSync('sha256', Buffer.concat([secret, shared]), transcript, INFO, 64));
  return { i2r: okm.subarray(0, 32), r2i: okm.subarray(32, 64) };
}

/** Uma direção cifrada: `seal` no lado que manda, `open` no lado que recebe. */
export class FrameCipher {
  private counter = 0n;

  constructor(private readonly key: Buffer) {}

  /** contador (8 bytes, BE) | texto cifrado | tag (16). */
  seal(plain: Buffer): Buffer {
    const ctr = Buffer.alloc(COUNTER_BYTES);
    ctr.writeBigUInt64BE(this.counter++);
    const c = createCipheriv('aes-256-gcm', this.key, Buffer.concat([Buffer.alloc(4), ctr]));
    c.setAAD(ctr);
    const body = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([ctr, body, c.getAuthTag()]);
  }

  /** null = contador fora de sequência (replay/reordenação) ou autenticação falhou. */
  open(frame: Buffer): Buffer | null {
    if (frame.length < COUNTER_BYTES + TAG_BYTES) return null;
    const ctr = frame.subarray(0, COUNTER_BYTES);
    if (ctr.readBigUInt64BE() !== this.counter) return null;
    try {
      const d = createDecipheriv('aes-256-gcm', this.key, Buffer.concat([Buffer.alloc(4), ctr]));
      d.setAAD(ctr);
      d.setAuthTag(frame.subarray(frame.length - TAG_BYTES));
      const plain = Buffer.concat([d.update(frame.subarray(COUNTER_BYTES, frame.length - TAG_BYTES)), d.final()]);
      this.counter++;
      return plain;
    } catch {
      return null;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// ed25519
// ---------------------------------------------------------------------------------------------------------------

/** Chave pública ed25519 crua em base64url (43 caracteres). */
export const PUB_RE = /^[A-Za-z0-9_-]{43}$/;
/** Assinatura ed25519 em base64url (86 caracteres). */
export const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

export interface SigningKey {
  privateKey: KeyObject;
  /** Pública crua, base64url. */
  pub: string;
}

export function newSigningKey(): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, pub: (publicKey.export({ format: 'jwk' }) as { x: string }).x };
}

/** PKCS#8 DER em base64 (para o mesh.json). */
export function exportSigningKey(k: SigningKey): string {
  return (k.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64');
}

export function importSigningKey(b64: unknown): SigningKey | null {
  if (typeof b64 !== 'string' || b64.length > 200) return null;
  try {
    const privateKey = createPrivateKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'pkcs8' });
    if (privateKey.asymmetricKeyType !== 'ed25519') return null;
    const pub = (createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string }).x;
    return { privateKey, pub };
  } catch {
    return null;
  }
}

export function signText(k: SigningKey, text: string): string {
  return edSign(null, Buffer.from(text, 'utf8'), k.privateKey).toString('base64url');
}

export function verifyText(pub: string, text: string, sig: string): boolean {
  if (!PUB_RE.test(pub) || !SIG_RE.test(sig)) return false;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub }, format: 'jwk' });
    return edVerify(null, Buffer.from(text, 'utf8'), key, Buffer.from(sig, 'base64url'));
  } catch {
    return false;
  }
}
