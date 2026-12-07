// O Gestor, do lado do servidor: o perfil do boneco (<dataDir>/manager.json) e a caixa de e-mails (<dataDir>/mail.json).
// Cada pedido real a um agente vira um e-mail do Gestor para ele; a "Nova demanda" da página vira um e-mail para o
// setor (e, se a pessoa quiser, também um pedido de verdade ao agente, pelo registro de mensagens). Tudo local: nada
// daqui vai para a rede nem sai da máquina; o snapshot leva só o resumo sem texto (ManagerMeta).
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseAppearanceParts } from '../../shared/appearance';
import { classifyDemand } from '../../shared/demand';
import { tr } from '../../shared/i18n';
import {
  briefOf, cleanMailText, MAIL_SECTORS, MANAGER_LIMITS, parseMail, parseProfile,
  type Mail, type MailSector, type ManagerMeta, type ManagerProfile,
} from '../../shared/manager';
import type { Activity, AgentInfo } from '../../shared/types';
import { errMsg, log } from '../log';

/** Quanto tempo um pedido mandado pela "Nova demanda" fica esperando o eco do transcript (para não virar 2 e-mails). */
const ECHO_MS = 10 * 60_000;

function readJsonFile(file: string | null): unknown {
  if (!file) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('{0} ilegível ({1}); começando do padrão.', [file, errMsg(err)]));
    return undefined;
  }
}

function writeJsonFile(file: string | null, data: unknown): void {
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch (err) {
    log.warn(tr('Não consegui gravar {0}: {1}', [file, errMsg(err)]));
  }
}

/** Para comparar o pedido mandado com o que volta do transcript (mascarado e cortado). */
function echoKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120);
}

export class ManagerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Resultado de mandar o pedido a um agente (MessageRegistry.send). */
export type DeliverResult = { ok: true } | { ok: false; reason: string };

export interface ManagerServiceDeps {
  /** Pasta de dados; null = só em memória (testes). */
  dataDir: string | null;
  /** Republica o snapshot. */
  onChange?: () => void;
  /** Agente por id (para nomear e conferir quem recebe). */
  agent?: (id: string) => Pick<AgentInfo, 'id' | 'name' | 'kind' | 'status'> | undefined;
  /** Manda o texto como pedido de verdade ao agente (o "Enviar também como pedido"). */
  deliver?: (agentId: string, text: string) => DeliverResult;
  now?: () => number;
  rand?: () => number;
}

export class ManagerService {
  private profile: ManagerProfile;
  private mails: Mail[] = [];
  private seq = 0;
  private readonly profileFile: string | null;
  private readonly mailFile: string | null;
  /** Pedidos da "Nova demanda" mandados de verdade e ainda esperando o eco do transcript. */
  private readonly echoes: Array<{ agentId: string; key: string; until: number }> = [];

  constructor(private readonly deps: ManagerServiceDeps) {
    this.profileFile = deps.dataDir ? join(deps.dataDir, 'manager.json') : null;
    this.mailFile = deps.dataDir ? join(deps.dataDir, 'mail.json') : null;
    this.profile = parseProfile(undefined, deps.rand);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  load(): void {
    const raw = readJsonFile(this.profileFile);
    this.profile = parseProfile(raw, this.deps.rand);
    // primeira vez: grava a semente sorteada (o boneco não muda a cada reinício até a pessoa escolher)
    if (raw === undefined) this.saveProfile();
    const m = readJsonFile(this.mailFile) as { mails?: unknown } | undefined;
    const list = Array.isArray(m?.mails) ? m.mails : [];
    const seen = new Set<string>();
    this.mails = [];
    for (const r of list.slice(0, MANAGER_LIMITS.mails)) {
      const mail = parseMail(r);
      if (mail && !seen.has(mail.id)) {
        seen.add(mail.id);
        this.mails.push(mail);
      }
    }
    this.mails.sort((a, b) => b.at - a.at);
  }

  getProfile(): ManagerProfile {
    return this.profile;
  }

  /** Todos os e-mails (o mais novo primeiro), só pela rota local. */
  list(): Mail[] {
    return this.mails;
  }

  meta(): ManagerMeta {
    let unread = 0;
    let pending = 0;
    for (const m of this.mails) {
      if (m.state === 'pending') pending++;
      else if (m.state === 'delivered') unread++;
    }
    return { ...this.profile, mail: { seq: this.seq, recent: this.mails.slice(0, MANAGER_LIMITS.recent).map(briefOf), unread, pending } };
  }

  private newMailId(): string {
    return `m${this.now().toString(36)}${randomBytes(4).toString('hex')}`;
  }

  private add(mail: Mail): Mail {
    this.mails.unshift(mail);
    if (this.mails.length > MANAGER_LIMITS.mails) {
      // some primeiro o arquivado mais velho, depois o mais velho de todos
      const i = this.mails.map((m) => m.state).lastIndexOf('archived');
      this.mails.splice(i >= 0 ? i : this.mails.length - 1, 1);
    }
    this.changed();
    return mail;
  }

  private changed(): void {
    this.seq++;
    this.saveMail();
    this.deps.onChange?.();
  }

  /** Um pedido novo ao vivo para um agente (Office.addActivity): vira e-mail, menos o eco de uma "Nova demanda". */
  onPrompt(agent: { id: string; name: string; kind: AgentInfo['kind'] }, activity: Activity): Mail | null {
    if (agent.kind === 'sub' || activity.kind !== 'prompt') return null;
    const text = cleanMailText(activity.detail || activity.text);
    if (!text) return null;
    const now = this.now();
    for (let i = this.echoes.length - 1; i >= 0; i--) if (this.echoes[i].until < now) this.echoes.splice(i, 1);
    const key = echoKey(text);
    const echo = this.echoes.findIndex((e) => e.agentId === agent.id && (e.key.startsWith(key.slice(0, 60)) || key.startsWith(e.key.slice(0, 60))));
    if (echo >= 0) {
      this.echoes.splice(echo, 1);
      return null;
    }
    return this.add({ id: this.newMailId(), at: activity.at || now, source: 'prompt', sector: classifyDemand(text), to: agent.id, toName: agent.name, text, state: 'delivered' });
  }

  /**
   * O agente terminou o turno: a demanda mais recente dele que ainda não foi concluída vira um e-mail de volta ao
   * Gestor ("concluí"). Um só por demanda; as mais velhas dele que ficaram abertas também fecham, sem e-mail.
   */
  onTurnDone(agent: AgentInfo, durationMs?: number): Mail | null {
    if (agent.kind !== 'main') return null;
    const open = this.mails.filter((m) => m.to === agent.id && (m.source === 'prompt' || m.source === 'demand') && !m.doneAt && m.state !== 'pending');
    if (!open.length) return null;
    const now = this.now();
    for (const m of open) m.doneAt = now;
    const last = open[0];
    const tasks = agent.tasks.filter((t) => t.status === 'completed').length;
    const minutes = durationMs !== undefined ? Math.round(durationMs / 60_000) : undefined;
    return this.add({
      id: this.newMailId(),
      at: now,
      source: 'done',
      sector: last.sector,
      to: agent.id,
      toName: agent.name,
      text: last.text,
      state: 'delivered',
      ref: last.id,
      ...(tasks ? { tasks } : {}),
      ...(minutes !== undefined ? { minutes } : {}),
    });
  }

  /** Aplica uma operação da página; lança ManagerError se não pode. */
  apply(raw: unknown): { profile: ManagerProfile; mails: Mail[]; mail?: Mail; delivered?: DeliverResult } {
    if (!raw || typeof raw !== 'object') throw new ManagerError(400, tr('operação inválida'));
    const r = raw as Record<string, unknown>;
    switch (r.op) {
      case 'profile': {
        const next: ManagerProfile = { ...this.profile, configured: true };
        if (r.seed !== undefined) {
          if (!Number.isInteger(r.seed) || (r.seed as number) < 0 || (r.seed as number) > 0xffffffff) throw new ManagerError(400, tr('aparência inválida'));
          next.seed = r.seed as number;
        }
        if (r.look !== undefined) {
          if (r.look !== 'f' && r.look !== 'm') throw new ManagerError(400, tr('aparência inválida'));
          next.look = r.look;
        }
        if (r.parts !== undefined) {
          if (r.parts === null) delete next.parts;
          else {
            const parts = parseAppearanceParts(r.parts);
            if (!parts) throw new ManagerError(400, tr('aparência inválida'));
            if (Object.keys(parts).length) next.parts = parts;
            else delete next.parts;
          }
        }
        this.profile = next;
        this.saveProfile();
        this.seq++;
        this.deps.onChange?.();
        return { profile: this.profile, mails: this.mails };
      }
      case 'send': {
        const text = cleanMailText(r.text);
        if (!text) throw new ManagerError(400, tr('escreva a demanda'));
        const sector = r.sector === undefined || r.sector === '' ? classifyDemand(text) : (r.sector as MailSector);
        if (!MAIL_SECTORS.includes(sector)) throw new ManagerError(400, tr('setor inválido'));
        let to: { id: string; name: string } | undefined;
        if (typeof r.agentId === 'string' && r.agentId) {
          const a = this.deps.agent?.(r.agentId);
          if (!a || a.kind === 'sub' || a.status === 'offline') throw new ManagerError(404, tr('agente não encontrado'));
          to = { id: a.id, name: a.name };
        }
        let delivered: DeliverResult | undefined;
        if (to && r.deliver === true) {
          delivered = this.deps.deliver ? this.deps.deliver(to.id, text) : { ok: false, reason: tr('mensagens desligadas') };
          if (delivered.ok) this.echoes.push({ agentId: to.id, key: echoKey(text), until: this.now() + ECHO_MS });
        }
        const mail = this.add({
          id: this.newMailId(),
          at: this.now(),
          source: 'demand',
          sector,
          ...(to ? { to: to.id, toName: to.name } : {}),
          text,
          state: to ? 'delivered' : 'pending',
        });
        return { profile: this.profile, mails: this.mails, mail, ...(delivered ? { delivered } : {}) };
      }
      case 'claim': {
        // demanda pendente no setor: o primeiro agente que aparece numa sala desse tipo recebe (idempotente)
        const mail = this.find(r.id);
        if (mail.state !== 'pending' || mail.to) return { profile: this.profile, mails: this.mails, mail };
        const a = typeof r.agentId === 'string' ? this.deps.agent?.(r.agentId) : undefined;
        if (!a || a.kind === 'sub' || a.status === 'offline') throw new ManagerError(404, tr('agente não encontrado'));
        mail.to = a.id;
        mail.toName = a.name;
        mail.state = 'delivered';
        this.changed();
        return { profile: this.profile, mails: this.mails, mail };
      }
      case 'read':
      case 'archive':
      case 'unarchive': {
        const mail = this.find(r.id);
        const next = r.op === 'read' ? (mail.state === 'delivered' ? 'read' : mail.state) : r.op === 'archive' ? 'archived' : mail.to ? 'read' : 'pending';
        if (next !== mail.state) {
          mail.state = next;
          this.changed();
        }
        return { profile: this.profile, mails: this.mails, mail };
      }
      default:
        throw new ManagerError(400, tr('operação inválida'));
    }
  }

  private find(id: unknown): Mail {
    const m = typeof id === 'string' ? this.mails.find((x) => x.id === id) : undefined;
    if (!m) throw new ManagerError(404, tr('e-mail não encontrado'));
    return m;
  }

  private saveProfile(): void {
    writeJsonFile(this.profileFile, this.profile);
  }

  private saveMail(): void {
    writeJsonFile(this.mailFile, { v: 1, mails: this.mails });
  }
}

/**
 * Rotas /api/manager (só o próprio computador; a trava fica em http/app.ts):
 *   GET  /api/manager  -> { profile, mails }
 *   POST /api/manager  {op, ...} -> { profile, mails, mail?, delivered? } | 4xx { error }
 */
export function createManagerRoutes(
  svc: ManagerService,
  io: { readJson(req: IncomingMessage): Promise<unknown>; sendJson(res: ServerResponse, status: number, body: unknown): void },
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const method = req.method ?? 'GET';
    if (method === 'GET' || method === 'HEAD') {
      io.sendJson(res, 200, { profile: svc.getProfile(), mails: svc.list() });
      return;
    }
    if (method !== 'POST') {
      req.resume();
      res.setHeader('Allow', 'GET, POST');
      io.sendJson(res, 405, { error: tr('método não permitido') });
      return;
    }
    io.readJson(req)
      .then((body) => io.sendJson(res, 200, svc.apply(body)))
      .catch((err: unknown) => {
        if (err instanceof ManagerError) io.sendJson(res, err.status, { error: err.message });
        else io.sendJson(res, 400, { error: errMsg(err) });
      });
  };
}
