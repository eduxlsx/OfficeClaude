// Ids opacos do resumo de rede: os ids locais de sala (= cwd normalizado) e de agente ("<conta>:<pid>",
// "<sessionId>:<agentId>") nunca saem pela rede. Cada sala ganha "f_" + 10 hex e cada agente "a_" + 8 hex,
// ALEATÓRIOS (nunca derivados do id local), estáveis enquanto a sala/o agente existir. Quem some por um resumo
// inteiro é esquecido (sweep) e, se voltar, renasce com id novo.
import { randomBytes } from 'node:crypto';

export interface NetIdSource {
  /** "f_" + 10 hex. */
  floorId(roomId: string): string;
  /** "a_" + 8 hex. */
  agentId(agentId: string): string;
}

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export class NetIds implements NetIdSource {
  private readonly floors = new Map<string, string>();
  private readonly agents = new Map<string, string>();
  private readonly seenFloors = new Set<string>();
  private readonly seenAgents = new Set<string>();

  constructor(private readonly bytes: (n: number) => Uint8Array = (n) => randomBytes(n)) {}

  floorId(roomId: string): string {
    return this.take(this.floors, this.seenFloors, roomId, 'f_', 5);
  }

  agentId(agentId: string): string {
    return this.take(this.agents, this.seenAgents, agentId, 'a_', 4);
  }

  /** A sala local de um id opaco de andar publicado (a visita diz em qual andar está). */
  roomOf(floorId: string): string | undefined {
    for (const [room, id] of this.floors) if (id === floorId) return room;
    return undefined;
  }

  /** Esquece o que não foi pedido desde a última chamada (chamar depois de cada resumo). */
  sweep(): void {
    for (const k of this.floors.keys()) if (!this.seenFloors.has(k)) this.floors.delete(k);
    for (const k of this.agents.keys()) if (!this.seenAgents.has(k)) this.agents.delete(k);
    this.seenFloors.clear();
    this.seenAgents.clear();
  }

  get size(): { floors: number; agents: number } {
    return { floors: this.floors.size, agents: this.agents.size };
  }

  private take(map: Map<string, string>, seen: Set<string>, key: string, prefix: string, n: number): string {
    seen.add(key);
    const cur = map.get(key);
    if (cur) return cur;
    const taken = new Set(map.values());
    let id: string;
    do id = `${prefix}${toHex(this.bytes(n))}`;
    while (taken.has(id));
    map.set(key, id);
    return id;
  }
}
