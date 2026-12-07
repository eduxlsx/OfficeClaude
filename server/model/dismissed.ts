// Sessões ociosas que o usuário tirou do escritório (botão "Limpar salas"). O Claude Code (e o app dele) deixa o
// processo de cada conversa vivo, então a sessão continua no registro e a sala não fecha sozinha. Aqui fica o id de cada
// sessão dispensada, para continuar fora depois de reiniciar o OfficeClaude; ela volta quando trabalhar de novo.
// Ids locais nunca saem desta máquina (nem na rede).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

/** Máximo guardado (as mais antigas saem primeiro). */
const MAX = 500;

export class DismissedStore {
  private readonly ids: Set<string>;

  constructor(private readonly file?: string) {
    this.ids = new Set(file ? load(file) : []);
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  add(ids: readonly string[]): void {
    let changed = false;
    for (const id of ids) {
      if (this.ids.has(id)) continue;
      this.ids.add(id);
      changed = true;
    }
    while (this.ids.size > MAX) this.ids.delete(this.ids.values().next().value as string);
    if (changed) this.save();
  }

  delete(id: string): void {
    if (this.ids.delete(id)) this.save();
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: 1, ids: [...this.ids] }));
      renameSync(tmp, this.file);
    } catch (err) {
      log.warnOnce(`dismissed:save:${errMsg(err)}`, tr('Salas limpas: não deu para salvar ({0}).', [errMsg(err)]));
    }
  }
}

function load(file: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { ids?: unknown };
    return Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string' && x.length <= 300).slice(-MAX) : [];
  } catch {
    return [];
  }
}
