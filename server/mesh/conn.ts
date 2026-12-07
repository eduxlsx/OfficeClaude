// Uma conexão TCP da rede online: quadros com tamanho (u32 BE) de no máximo MESH_LIMITS.frameBytes, o handshake de
// crypto.ts e depois mensagens JSON cifradas (wire.ts). Limites:
// - handshake em até HANDSHAKE_MS, senão cai;
// - sem nenhuma mensagem por IDLE_MS, cai (o nó manda resumo a cada 15 s, então isso só pega conexão morta);
// - mais que MESH_LIMITS.messagesPerMinute mensagens num minuto, cai;
// - quadro que não abre (contador fora de sequência = replay, ou tag errada) derruba a conexão na hora.
// Quem não prova o segredo recebe `authFailed` (o nó aplica o backoff por IP).
import { randomBytes } from 'node:crypto';
import type { Socket } from 'node:net';
import { MESH_LIMITS } from '../../shared/network/mesh';
import {
  checkProof,
  deriveKeys,
  FrameCipher,
  handshakeProof,
  MAGIC,
  NONCE_BYTES,
  PROOF_BYTES,
  PUB_BYTES,
  transcriptOf,
  x25519Pair,
  x25519Shared,
  type X25519Pair,
} from './crypto';

export const HANDSHAKE_MS = 10_000;
export const IDLE_MS = 90_000;
const HEADER_BYTES = 4;
/** Folga do quadro cifrado sobre o texto (contador + tag) e do JSON do envelope. */
const MAX_FRAME = MESH_LIMITS.frameBytes + 4096;

export type CloseReason =
  | 'auth'
  | 'replay'
  | 'protocol'
  | 'timeout'
  | 'idle'
  | 'rate'
  | 'too_large'
  | 'closed'
  | 'local'
  | 'error';

export interface MeshConnEvents {
  /** Handshake concluído: pode mandar. `transcript` é assinado no hello. */
  onOpen(conn: MeshConn): void;
  /** JSON decifrado (ainda não validado). */
  onMessage(conn: MeshConn, msg: unknown): void;
  onClose(conn: MeshConn, reason: CloseReason): void;
}

type State = 'hs1' | 'hs2' | 'hs3' | 'open' | 'closed';

export class MeshConn {
  /** Id do membro do outro lado (depois do hello). */
  memberId?: string;
  /** "ip" do outro lado. */
  readonly remoteIp: string;
  readonly openedAt: number;
  transcript?: Buffer;
  private state: State;
  private buf: Buffer = Buffer.alloc(0);
  private readonly eph: X25519Pair = x25519Pair();
  private readonly nonce = randomBytes(NONCE_BYTES);
  private tx?: FrameCipher;
  private rx?: FrameCipher;
  private hsTimer?: NodeJS.Timeout;
  private idleTimer?: NodeJS.Timeout;
  private window = { start: 0, n: 0 };

  constructor(
    readonly socket: Socket,
    /** true = esta máquina ligou (initiator). */
    readonly outbound: boolean,
    private readonly secret: Buffer,
    private readonly ev: MeshConnEvents,
    private readonly now: () => number = Date.now,
    /** Endpoint discado (só outbound). */
    readonly dialed?: string,
  ) {
    this.remoteIp = socket.remoteAddress ?? '';
    this.openedAt = now();
    this.state = outbound ? 'hs2' : 'hs1';
    socket.setNoDelay(true);
    socket.on('data', (d: Buffer) => this.onData(d));
    socket.on('error', () => this.close('error'));
    socket.on('close', () => this.close('closed'));
    this.hsTimer = setTimeout(() => this.close('timeout'), HANDSHAKE_MS);
    this.hsTimer.unref?.();
    if (outbound) {
      const start = () => this.writeFrame(Buffer.concat([MAGIC, this.nonce, this.eph.publicRaw]));
      if (socket.connecting) socket.once('connect', start);
      else start();
    }
  }

  get isOpen(): boolean {
    return this.state === 'open';
  }

  /** Manda uma mensagem (JSON) cifrada. false se a conexão não está aberta ou o quadro é grande demais. */
  send(msg: unknown): boolean {
    if (this.state !== 'open' || !this.tx) return false;
    const plain = Buffer.from(JSON.stringify(msg), 'utf8');
    if (plain.length > MESH_LIMITS.frameBytes) return false;
    this.writeFrame(this.tx.seal(plain));
    return true;
  }

  close(reason: CloseReason): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    if (this.hsTimer) clearTimeout(this.hsTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (reason === 'local' && !this.socket.destroyed) {
      // Fechamento educado: o que já foi escrito (bye) sai antes; o destroy vem depois, por garantia.
      this.socket.end();
      setTimeout(() => this.socket.destroy(), 1_000).unref?.();
    } else this.socket.destroy();
    this.ev.onClose(this, reason);
  }

  /** O estado muda dentro do laço (onFrame pode fechar a conexão). */
  private isAlive(): boolean {
    return this.state !== 'closed';
  }

  private writeFrame(body: Buffer): void {
    if (this.socket.destroyed) return;
    const head = Buffer.alloc(HEADER_BYTES);
    head.writeUInt32BE(body.length);
    this.socket.write(Buffer.concat([head, body]));
  }

  private onData(d: Buffer): void {
    if (this.state === 'closed') return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.buf.length >= HEADER_BYTES && this.isAlive()) {
      const len = this.buf.readUInt32BE(0);
      if (len > MAX_FRAME || len === 0) return this.close('too_large');
      if (this.buf.length < HEADER_BYTES + len) return;
      const frame = this.buf.subarray(HEADER_BYTES, HEADER_BYTES + len);
      this.buf = this.buf.subarray(HEADER_BYTES + len);
      this.onFrame(Buffer.from(frame));
    }
  }

  private onFrame(frame: Buffer): void {
    switch (this.state) {
      case 'hs1': {
        // Quem ouve: recebe nonceI|pubI e responde nonceR|pubR|provaR.
        if (frame.length !== MAGIC.length + NONCE_BYTES + PUB_BYTES || !frame.subarray(0, MAGIC.length).equals(MAGIC)) return this.close('protocol');
        const nonceI = frame.subarray(MAGIC.length, MAGIC.length + NONCE_BYTES);
        const pubI = frame.subarray(MAGIC.length + NONCE_BYTES);
        const shared = x25519Shared(this.eph.privateKey, pubI);
        if (!shared) return this.close('protocol');
        const t = transcriptOf(nonceI, pubI, this.nonce, this.eph.publicRaw);
        this.transcript = t;
        const keys = deriveKeys(this.secret, shared, t);
        this.rx = new FrameCipher(keys.i2r);
        this.tx = new FrameCipher(keys.r2i);
        this.writeFrame(Buffer.concat([MAGIC, this.nonce, this.eph.publicRaw, handshakeProof(this.secret, 'responder', t)]));
        this.state = 'hs3';
        return;
      }
      case 'hs2': {
        // Quem ligou: confere a prova de quem ouve e manda a própria.
        if (frame.length !== MAGIC.length + NONCE_BYTES + PUB_BYTES + PROOF_BYTES || !frame.subarray(0, MAGIC.length).equals(MAGIC)) return this.close('protocol');
        const nonceR = frame.subarray(MAGIC.length, MAGIC.length + NONCE_BYTES);
        const pubR = frame.subarray(MAGIC.length + NONCE_BYTES, MAGIC.length + NONCE_BYTES + PUB_BYTES);
        const proofR = frame.subarray(MAGIC.length + NONCE_BYTES + PUB_BYTES);
        const shared = x25519Shared(this.eph.privateKey, pubR);
        if (!shared) return this.close('protocol');
        const t = transcriptOf(this.nonce, this.eph.publicRaw, nonceR, pubR);
        if (!checkProof(this.secret, 'responder', t, proofR)) return this.close('auth');
        this.transcript = t;
        const keys = deriveKeys(this.secret, shared, t);
        this.tx = new FrameCipher(keys.i2r);
        this.rx = new FrameCipher(keys.r2i);
        this.writeFrame(handshakeProof(this.secret, 'initiator', t));
        return this.opened();
      }
      case 'hs3':
        if (!this.transcript || !checkProof(this.secret, 'initiator', this.transcript, frame)) return this.close('auth');
        return this.opened();
      case 'open': {
        const plain = this.rx!.open(frame);
        if (!plain) return this.close('replay');
        const t = this.now();
        if (t - this.window.start >= 60_000) this.window = { start: t, n: 0 };
        if (++this.window.n > MESH_LIMITS.messagesPerMinute) return this.close('rate');
        this.touch();
        let msg: unknown;
        try {
          msg = JSON.parse(plain.toString('utf8'));
        } catch {
          return this.close('protocol');
        }
        this.ev.onMessage(this, msg);
        return;
      }
      default:
        return;
    }
  }

  private opened(): void {
    if (this.hsTimer) clearTimeout(this.hsTimer);
    this.hsTimer = undefined;
    this.state = 'open';
    this.touch();
    this.ev.onOpen(this);
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close('idle'), IDLE_MS);
    this.idleTimer.unref?.();
  }
}
