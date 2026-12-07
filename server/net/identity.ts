// Identidade local do OfficeClaude (<dataDir>/identity.json), sem conta nem servidor: um id aleatório
// (16 hex, crypto.randomBytes(8)) gerado na primeira execução e que nunca muda, mais o nome da pessoa e o nome do
// escritório, escolhidos na primeira abertura da página (PUT /api/net/identity) e editáveis em Configurações.
// Nada sai do computador por aqui: o resumo de rede (summary.ts) é que leva id, nome e escritório aos pares.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isIdentityId, parseIdentityName } from '../../shared/network/identity';
import type { NetIdentity, NetIdentityMeta, NetIdentityResponse, NetIdentityUpdate } from '../../shared/network/types';
import { tr } from '../../shared/i18n';
import { errMsg, log } from '../log';

export interface IdentityStoreOptions {
  /** Caminho do identity.json; null = só em memória (testes). */
  file: string | null;
  now?: () => number;
  /** Bytes aleatórios (padrão crypto.randomBytes). */
  random?: (n: number) => Buffer;
  onChange?: () => void;
}

/** Resultado de uma edição: a identidade nova ou o motivo da recusa. */
export type IdentityUpdateResult = { ok: true; response: NetIdentityResponse } | { ok: false; error: string };

const isIso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

export class IdentityStore {
  private identity: NetIdentity;
  private readonly now: () => number;
  private readonly random: (n: number) => Buffer;

  constructor(private readonly o: IdentityStoreOptions) {
    this.now = o.now ?? Date.now;
    this.random = o.random ?? ((n) => randomBytes(n));
    this.identity = this.fresh();
  }

  /**
   * Lê o arquivo. Sem ele (primeira execução) ou com o id estragado: id novo, gravado na hora. Nome ou escritório
   * inválidos no arquivo viram vazios (a página pede de novo).
   */
  load(): void {
    if (!this.o.file) return;
    let raw: Record<string, unknown> | undefined;
    try {
      const j = JSON.parse(readFileSync(this.o.file, 'utf8')) as unknown;
      if (j && typeof j === 'object' && !Array.isArray(j)) raw = j as Record<string, unknown>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('Identidade: não consegui ler {0} ({1}); criei uma nova.', [this.o.file, errMsg(err)]));
    }
    if (raw && isIdentityId(raw.id)) {
      const created = isIso(raw.createdAt) ? raw.createdAt : new Date(this.now()).toISOString();
      this.identity = {
        id: raw.id,
        name: parseIdentityName(raw.name) ?? '',
        office: parseIdentityName(raw.office) ?? '',
        createdAt: created,
        updatedAt: isIso(raw.updatedAt) ? raw.updatedAt : created,
      };
      return;
    }
    this.identity = this.fresh();
    this.persist();
  }

  get(): NetIdentity {
    return { ...this.identity };
  }

  configured(): boolean {
    return !!this.identity.name && !!this.identity.office;
  }

  response(): NetIdentityResponse {
    return { identity: this.get(), configured: this.configured() };
  }

  meta(): NetIdentityMeta {
    const i = this.identity;
    return { id: i.id, name: i.name, office: i.office, configured: this.configured() };
  }

  /** PUT /api/net/identity: os dois campos obrigatórios, validados com parseIdentityName. */
  update(body: unknown): IdentityUpdateResult {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Partial<Record<keyof NetIdentityUpdate, unknown>>) : {};
    const name = parseIdentityName(b.name);
    if (!name) return { ok: false, error: tr('nome inválido (de 1 a 40 caracteres, sem caracteres de controle)') };
    const office = parseIdentityName(b.office);
    if (!office) return { ok: false, error: tr('nome do escritório inválido (de 1 a 40 caracteres, sem caracteres de controle)') };
    if (name !== this.identity.name || office !== this.identity.office) {
      this.identity = { ...this.identity, name, office, updatedAt: new Date(this.now()).toISOString() };
      this.persist();
      this.o.onChange?.();
    }
    return { ok: true, response: this.response() };
  }

  private fresh(): NetIdentity {
    const at = new Date(this.now()).toISOString();
    return { id: this.random(8).toString('hex'), name: '', office: '', createdAt: at, updatedAt: at };
  }

  /** Gravação atômica (arquivo temporário + rename), a 600 (sem efeito no Windows; o id não é segredo, vai em todo anúncio UDP). */
  private persist(): void {
    if (!this.o.file) return;
    try {
      mkdirSync(dirname(this.o.file), { recursive: true });
      const tmp = `${this.o.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.identity, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, this.o.file);
    } catch (err) {
      log.warn(tr('Identidade: não consegui gravar {0} ({1}).', [this.o.file, errMsg(err)]));
    }
  }
}
