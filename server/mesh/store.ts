// <dataDir>/mesh.json (modo 0600): o estado da rede online desta máquina. Leva o SEGREDO da rede e a chave privada
// ed25519 deste escritório: nunca vai para log, nem para o resumo, nem para a página (que só recebe o código de
// convite pela porta local). Gravação atômica (tmp + rename). Arquivo ilegível ou de outra versão = sem rede.
//
//   v        1
//   secret   hex do segredo (32 bytes); ausente = fora de qualquer rede online
//   signKey  PKCS#8 da chave ed25519 do escritório (fica mesmo saindo da rede: é a identidade assinada dele)
//   seeds    endpoints do código de convite usado para entrar
//   pins     id -> chave pública ed25519 vista primeiro (um membro que repassa não pode trocar a de outro)
//   cards    últimos cartões conhecidos (para religar depois de reiniciar)
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isIdentityId } from '../../shared/network/identity';
import { MESH_LIMITS } from '../../shared/network/mesh';
import { tr } from '../../shared/i18n';
import { errMsg, log } from '../log';
import { exportSigningKey, importSigningKey, newSigningKey, PUB_RE, type SigningKey } from './crypto';
import { formatEndpoint, parseEndpoint, SECRET_BYTES } from './invite';
import { parseCard, type MemberCard } from './wire';

export interface MeshState {
  secret?: Buffer;
  signKey: SigningKey;
  seeds: string[];
  pins: Map<string, string>;
  cards: MemberCard[];
}

interface MeshFile {
  v: 1;
  secret?: string;
  signKey: string;
  seeds: string[];
  pins: Record<string, string>;
  cards: MemberCard[];
}

export class MeshStore {
  state: MeshState;
  private saveTimer?: NodeJS.Timeout;

  constructor(private readonly file: string | null) {
    this.state = { signKey: newSigningKey(), seeds: [], pins: new Map(), cards: [] };
  }

  load(): void {
    if (!this.file) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (err) {
      // Sem o nome do arquivo no log além do caminho: o conteúdo nunca aparece.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('Rede online: não consegui ler {0} ({1}); começo fora da rede online.', [this.file, errMsg(err)]));
      return;
    }
    const r = raw as Partial<MeshFile> | null;
    if (!r || r.v !== 1) return;
    const signKey = importSigningKey(r.signKey);
    if (!signKey) return;
    const secret = typeof r.secret === 'string' && /^[0-9a-f]{64}$/.test(r.secret) ? Buffer.from(r.secret, 'hex') : undefined;
    const seeds = (Array.isArray(r.seeds) ? r.seeds : [])
      .map(parseEndpoint)
      .filter((e): e is NonNullable<typeof e> => !!e)
      .slice(0, MESH_LIMITS.codeEndpoints)
      .map(formatEndpoint);
    const pins = new Map<string, string>();
    if (r.pins && typeof r.pins === 'object') {
      for (const [id, pub] of Object.entries(r.pins).slice(0, MESH_LIMITS.members * 4)) if (isIdentityId(id) && typeof pub === 'string' && PUB_RE.test(pub)) pins.set(id, pub);
    }
    const cards = (Array.isArray(r.cards) ? r.cards : [])
      .slice(0, MESH_LIMITS.members)
      .map(parseCard)
      .filter((c): c is MemberCard => !!c && pins.get(c.id) === c.pub);
    this.state = { secret: secret?.length === SECRET_BYTES ? secret : undefined, signKey, seeds, pins, cards };
  }

  /** Grava logo depois (várias mudanças seguidas = uma gravação). */
  save(): void {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 1_000);
    this.saveTimer.unref?.();
  }

  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.file) return;
    const s = this.state;
    const data: MeshFile = {
      v: 1,
      ...(s.secret ? { secret: s.secret.toString('hex') } : {}),
      signKey: exportSigningKey(s.signKey),
      seeds: s.seeds,
      pins: Object.fromEntries(s.pins),
      cards: s.cards,
    };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
      } catch {
        // Windows: o modo não diz nada; a pasta de dados já é do usuário.
      }
      renameSync(tmp, this.file);
    } catch (err) {
      log.warnOnce(`mesh-save:${errMsg(err)}`, tr('Rede online: não consegui gravar {0} ({1}).', [this.file, errMsg(err)]));
    }
  }
}
