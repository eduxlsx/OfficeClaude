// Escritório montável no mundo: transforma o snapshot (uma sala por projeto) no que o prédio mostra no modo atual.
//   project -> o snapshot como veio;
//   typed   -> as salas viram as áreas do escritório, e cada agente vai para a área do tipo do que está fazendo
//              (fixação do projeto antes; subagente sem tipo ainda fica com o pai);
//   open    -> uma sala dupla só, com todo mundo.
// Nos três modos, a sala fixa do Gestor vem antes de todas (slot -1: fica com a primeira vaga do prédio) e nenhum
// agente vai para ela.
// A lista lateral continua por projeto: só o mundo usa o snapshot transformado.
import { hash32 } from '../../../shared/hash';
import { tr } from '../../../shared/i18n';
import { areaTypeName, type AreaType, type OfficeArea } from '../../../shared/office';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../shared/types';
import { WorkTypeTracker, type WorkType } from '../../../shared/worktype';

export const AREA_ROOM_PREFIX = 'area:';

export function areaRoomId(areaId: string): string {
  return AREA_ROOM_PREFIX + areaId;
}

export function areaDisplayName(area: OfficeArea): string {
  return area.name || tr(areaTypeName(area.type));
}

/** Id da sala do Gestor no mundo. */
export function managerRoomId(area: OfficeArea): string {
  return areaRoomId(area.id);
}

function managerRoom(area: OfficeArea): RoomInfo {
  return { id: managerRoomId(area), name: areaDisplayName(area), path: '', slot: -1, seed: hash32(area.id), createdAt: 0, area };
}

/** Salas fixas (Gestor e reuniões), sempre no prédio, sem agentes mapeados para elas. */
function fixedRooms(office: { manager?: OfficeArea; meeting?: OfficeArea }): RoomInfo[] {
  return [office.manager, office.meeting].filter((a): a is OfficeArea => !!a).map(managerRoom);
}

export class OfficeMapper {
  private readonly trackers = new Map<string, WorkTypeTracker>();
  /** Área atual de cada agente (para não trocar entre duas salas do mesmo tipo a cada snapshot). */
  private readonly assigned = new Map<string, string>();
  /** Projeto -> área com mais agentes dele agora (para focar a "sala" de um projeto da lista lateral). */
  private readonly projectArea = new Map<string, string>();

  /** Área (id de sala no mundo) onde estão os agentes de um projeto, no modo atual. */
  areaOfProject(roomId: string): string | undefined {
    return this.projectArea.get(roomId);
  }

  /** Tipo firme do trabalho do agente agora (undefined antes do primeiro sinal). */
  workType(agentId: string): WorkType | undefined {
    return this.trackers.get(agentId)?.current;
  }

  private tracker(agentId: string): WorkTypeTracker {
    let t = this.trackers.get(agentId);
    if (!t) {
      t = new WorkTypeTracker();
      this.trackers.set(agentId, t);
    }
    return t;
  }

  map(snap: OfficeSnapshot, now: number): OfficeSnapshot {
    const office = snap.meta.office;
    this.projectArea.clear();
    if (!office) return snap;
    const live = new Set(snap.agents.map((a) => a.id));
    for (const id of [...this.trackers.keys()]) if (!live.has(id)) this.trackers.delete(id);
    for (const id of [...this.assigned.keys()]) if (!live.has(id)) this.assigned.delete(id);
    const manager: RoomInfo[] = fixedRooms(office);
    if (office.mode === 'project' || !office.areas.length) {
      // o tipo do trabalho de cada um continua acompanhado (as demandas pendentes do Gestor vão para quem faz o tipo)
      for (const a of snap.agents) this.tracker(a.id).observe(a.activity, now);
      return manager.length ? { ...snap, rooms: [...manager, ...snap.rooms] } : snap;
    }
    const areas = office.mode === 'open' ? [{ ...office.areas[0], span: 2 as const }] : office.areas;
    const rooms: RoomInfo[] = areas.map((a, i) => ({
      id: areaRoomId(a.id),
      name: areaDisplayName(a),
      path: '',
      slot: i,
      seed: hash32(a.id),
      createdAt: 0,
      area: a,
    }));

    const load = new Map<string, number>();
    const byId = new Map(snap.agents.map((a) => [a.id, a]));
    const mapped = new Map<string, string>();
    const place = (a: AgentInfo): string => {
      const known = mapped.get(a.id);
      if (known) return known;
      const type = this.tracker(a.id).observe(a.activity, now);
      let area: string | undefined;
      if (office.mode === 'open') area = rooms[0].id;
      else {
        const pin = office.pins[a.roomId];
        if (pin) area = areaRoomId(pin);
        else if (type) area = this.pick(areas, type, a.id, load);
        else if (a.kind === 'sub' && a.parentId && byId.has(a.parentId)) area = place(byId.get(a.parentId)!);
        else area = this.assigned.get(a.id) ?? this.pick(areas, 'code', a.id, load);
      }
      if (!rooms.some((r) => r.id === area)) area = rooms[0].id;
      mapped.set(a.id, area);
      this.assigned.set(a.id, area);
      load.set(area, (load.get(area) ?? 0) + 1);
      return area;
    };
    const agents = snap.agents.map((a) => ({ ...a, roomId: place(a) }));

    // projeto -> área com mais agentes dele
    const votes = new Map<string, Map<string, number>>();
    for (const a of snap.agents) {
      const area = mapped.get(a.id)!;
      const m = votes.get(a.roomId) ?? new Map<string, number>();
      m.set(area, (m.get(area) ?? 0) + 1);
      votes.set(a.roomId, m);
    }
    for (const [room, m] of votes) this.projectArea.set(room, [...m.entries()].sort((x, y) => y[1] - x[1])[0][0]);

    return { ...snap, rooms: [...manager, ...rooms], agents };
  }

  /** Área do tipo (a atual do agente, se for desse tipo; senão a menos cheia); sem área do tipo: geral, código, a 1ª. */
  private pick(areas: readonly OfficeArea[], type: WorkType, agentId: string, load: Map<string, number>): string {
    const prev = this.assigned.get(agentId);
    const of = (t: AreaType) => areas.filter((a) => a.type === t);
    const list = of(type).length ? of(type) : of('general').length ? of('general') : of('code').length ? of('code') : [areas[0]];
    if (prev && list.some((a) => areaRoomId(a.id) === prev)) return prev;
    let best = list[0];
    for (const a of list) if ((load.get(areaRoomId(a.id)) ?? 0) < (load.get(areaRoomId(best.id)) ?? 0)) best = a;
    return areaRoomId(best.id);
  }
}

/**
 * Demandas pendentes no setor (meta.manager) que já têm quem receba: o primeiro agente principal presente numa sala
 * daquele tipo (no modo por projeto, quem está trabalhando nesse tipo agora). Setor geral sem sala geral: qualquer um.
 * `mapped` é o snapshot já passado pelo OfficeMapper. Puro: a página manda o `claim` ao servidor (que é idempotente).
 */
export function pendingClaims(mapped: OfficeSnapshot, workType: (agentId: string) => WorkType | undefined): Array<{ mailId: string; agentId: string }> {
  const mail = mapped.meta.manager?.mail;
  if (!mail?.pending) return [];
  const typeOfRoom = new Map(mapped.rooms.map((r) => [r.id, r.area?.type]));
  const hasGeneral = mapped.rooms.some((r) => r.area?.type === 'general');
  const present = mapped.agents.filter((a) => a.kind === 'main' && a.status !== 'offline' && a.status !== 'done');
  const out: Array<{ mailId: string; agentId: string }> = [];
  for (const b of mail.recent) {
    if (b.state !== 'pending' || b.to) continue;
    const who = present.find((a) => {
      const roomType = typeOfRoom.get(a.roomId);
      if (b.sector === 'general') return roomType === 'general' || !hasGeneral;
      return roomType === b.sector || (!roomType && workType(a.id) === b.sector);
    });
    if (who) out.push({ mailId: b.id, agentId: who.id });
  }
  return out;
}
