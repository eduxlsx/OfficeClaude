// Simulação do escritório: concilia snapshots do servidor com os personagens e salas do mundo,
// planeja comportamentos e executa as filas de passos a cada frame.
import { partsKey } from '../../../../shared/appearance';
import type { AgentInfo, AgentStatus, OfficeSnapshot, Provider, RoomInfo } from '../../../../shared/types';
import type { ArtModule, Dir, RoomTheme } from '../../art/api';
import type { WorldOptions } from '../api';
import { COL_W, COMPACT_DELAY_MS, DISMANTLE_DELAY_MS, FOOT_DX, FOOT_DY, MISSING_DEBOUNCE_MS, RUN_SPEED, TILE, WALK_SPEED } from '../constants';
import { assembleBuilding, type BuildingLayout } from '../layout/building';
import { RECEPTION_ID } from '../layout/core';
import { columnsFor, inRect } from '../layout/geometry';
import { layoutProjectRoom } from '../layout/room';
import { layoutArea, typeTheme } from '../layout/area';
import type { AreaLayout, SpotDef, SpotKind } from '../layout/types';
import { PathFinder } from '../path/astar';
import { BLOCKED, FREE, SEAT } from '../path/grid';
import { PROGRAM_SEED } from '../social/gathering';
import { hasTrait, personaOf, soloWeights } from '../social/persona';
import { Social } from '../social/social';
import { browserStorage, type StorageLike } from '../social/wallet';
import {
  canDismantle,
  chooseSeat,
  idleSitMs,
  isLastInRoom,
  isLongIdle,
  modeFor,
  pickIdleActivity,
  roomActivity,
  shouldRun,
  type IdleActivity,
  type Mode,
} from './behavior';
import { Character, dirOf, facing } from './character';
import { Elevator } from './elevator';
import { RoomFxState } from './github';
import { RoomState } from './room-state';
import { countShells, latestShellDone, shellLabel, shellStage, shellWaitSince, spinDir, spinPhase, yawnPhase } from './shell';
import { SpotRegistry } from './spots';
import type { Step } from './steps';
import { EXIT_RADIUS, NO_INTENT, stepFree, tileAt, VISITOR_LANYARD, type VisitorIntent } from './visitor';
import { guestInfo, GUEST_LINES } from './guest';
import type { GuestInfo } from '../../../../shared/network/social';
import { tr } from '../../../../shared/i18n';
import { MANAGER_ID, type MailBrief, type ManagerMeta } from '../../../../shared/manager';
import { managerBreakMs, managerInfo, MANAGER_TYPE_MS, pickManagerActivity } from './manager';
import { CELEBRATE_MS, MOOD, MOTIVATE_MS } from '../../../../shared/economy';
import {
  CELEBRATE_LINES, CHAT_MS, COMPLAIN_MS, COMPLAINT_LINES, FRUSTRATION_LINES, GREETING_LINES, MEETING_EVERY_MS, MEETING_LINES, MEETING_MS,
  MOTIVATE_LINES, PARTY_FOOD, PARTY_LINES, pickLine, PRESENT_LINES, PRESENT_MS, STRUGGLE_ERRORS, VICTORY_LINES, WORK_TALK,
} from './lines-work';

/**
 * Efeito visual pontual pedido pela simulação ao render (drenado a cada frame): confete (shell
 * concluído), moedinhas voando de quem perdeu a aposta para quem ganhou e brilho (espelho).
 */
export type WorldEffect =
  | { kind: 'confetti'; charId: string; at: number }
  | { kind: 'coins'; charId: string; toId: string; at: number }
  | { kind: 'sparkle'; charId: string; at: number }
  /** E-mail do Gestor: de `charId` até um personagem (`toId`) ou até um ponto do mundo (`to`, px), como o quadro da sala. */
  | { kind: 'envelope'; charId: string; toId?: string; to?: { x: number; y: number }; at: number };

export { SHELL_DONE_TOOL } from './shell';

/** Como o `Sim` roda (fixo na criação). */
export interface SimMode {
  /**
   * Visita ao escritório de um par (cena Visita): nenhum tempo vem do par (os `statusSince` são "agora", na entrada),
   * então nada que dependa de há quanto tempo (pipoca, giros, teia, bocejos e cochilo de quem espera um shell, cochilo
   * de quem está à toa há muito tempo, cronômetro do balão); mais o visitante e as luzes da visita.
   */
  visit?: boolean;
}

/** Luzes da visita: 'away' (pausado) apaga tudo; 'discreet' acende as salas vazias; 'live' é o `Sim` de sempre. */
export type VisitLight = 'live' | 'discreet' | 'away';
/** Comemoração (shell concluído) e lamento (falhou/morto). */
const CHEER_MS = 2_200;
const SULK_MS = 4_000;
const MAX_EFFECTS = 32;
/** Dono das reservas dos lugares de uma sala fantasma (endereço antigo de uma mudança). */
const GHOST_OWNER = '@mudança';

/** Colunas que a sala ocupa (área dupla do escritório montável = 2). */
function spanOf(info: RoomInfo): 1 | 2 {
  return info.area?.span === 2 ? 2 : 1;
}

const FALLBACK_THEME: RoomTheme = {
  carpet: '#5b7fa6',
  carpet2: '#4f7093',
  wall: { base: '#e7e3db', trim: '#9b9184', pattern: 'plain' },
  accent: '#3f7fd8',
  deskVariant: 'wood',
  chairVariant: 'black',
};

const LOUNGE_SEATS: SpotKind[] = ['sofa', 'armchair', 'beanbag'];
/** Onde dá para sentar e mexer no celular. */
const PHONE_SEATS: SpotKind[] = ['beanbag', 'sofa', 'armchair', 'cafe_seat', 'bench'];
/** Assentos de descanso possíveis já na carga inicial (bancos de corredor/banheiro não). */
const INITIAL_LOUNGE_SEATS: SpotKind[] = ['sofa', 'armchair', 'beanbag', 'cafe_seat'];
/** Fração dos ociosos elegíveis que começa fora da mesa. */
const INITIAL_LOUNGE_SHARE = 0.15;
/** Só quem está ocioso há pelo menos isto pode começar descansando (quem acabou de parar volta logo). */
const INITIAL_LOUNGE_MIN_IDLE_MS = 90_000;
/** Ninguém sai para passear nos primeiros segundos depois de abrir a página. */
const INITIAL_OUTING_DELAY_MS = 5_000;
const ENTER_MS = 180;

function between(rng: () => number, a: number, b: number): number {
  return a + rng() * (b - a);
}

/** O que define a aparência de um personagem (muda quando o personagem é editado). */
const lookSig = (a: AgentInfo): string => `${a.seed}|${a.look}|${partsKey(a.parts)}`;

export class Sim {
  readonly chars = new Map<string, Character>();
  readonly rooms = new Map<string, RoomState>();
  readonly spots = new SpotRegistry();
  readonly elevators: Elevator[] = [];
  building: BuildingLayout;
  readonly finder: PathFinder;
  /** Incrementa quando o prédio muda (salas surgem/somem, largura). */
  layoutVersion = 0;
  now = 0;
  initialized = false;
  /** furnitureId -> até quando a máquina está em uso (cafeteira passando café). */
  readonly machineUntil = new Map<string, number>();
  /** Cabines ocupadas (furnitureId). */
  readonly stallBusy = new Set<string>();
  /** Vida social: rodas dos ociosos, personalidades e carteiras (social/social.ts). */
  readonly social: Social;
  /** Depuração: agentes forçados a encerrar e salas forçadas a sumir do snapshot. */
  readonly forcedOffline = new Set<string>();
  readonly hiddenRooms = new Set<string>();
  /** Agentes dispensados pelo usuário (ui/dismiss.ts; já com os subagentes deles): saem como quem encerra a sessão. */
  private dismissed: ReadonlySet<string> = new Set();
  /** Salas em que todo mundo foi dispensado: somem junto (do contrário fica uma sala acesa e vazia). */
  private dismissedRooms = new Set<string>();
  /** Contas do snapshot (id -> cor/letra/ferramenta) para etiquetas: a do Codex ganha chip vazado e o selo. */
  accounts = new Map<string, { short: string; color: string; name: string; provider?: Provider }>();
  /** Depuração: salas/agentes extras mesclados a cada snapshot (sessões simuladas). */
  injected: { rooms: RoomInfo[]; agents: AgentInfo[] } = { rooms: [], agents: [] };
  /** Depuração: campos sobrepostos a agentes reais do snapshot (ex.: shells forçados). */
  readonly agentPatches = new Map<string, Partial<AgentInfo>>();
  /** Efeitos pontuais (confete) para o render desenhar; o render esvazia a lista. */
  readonly effects: WorldEffect[] = [];
  /** Festa e alarme das salas (eventos do GitHub; sim/github.ts). */
  readonly roomFx = new RoomFxState();
  private lastSnapshot: OfficeSnapshot | null = null;
  /** Desde quando há uma vaga livre antes da última sala (0 = não há). */
  private gapSince = 0;
  private moveSeq = 0;
  private shrinkPending = false;
  private nextHousekeeping = 0;
  /** Comemoração: quando servir refrigerante, salgado e suco na sala. */
  private readonly partyFood: { roomId: string; at: number }[] = [];
  private nextMeetingCheck = 0;
  /** Última reunião de cada principal na sala de reuniões. */
  private readonly lastMeeting = new Map<string, number>();
  /** Quando o Gestor motivou cada um pela última vez. */
  private readonly motivatedAt = new Map<string, number>();
  private nextAmbientAt = 0;
  private readonly nextComplainAt = new Map<string, number>();
  private readonly nextChatAt = new Map<string, number>();
  /** Erros seguidos de cada um (o próximo acerto depois de vários vira frase de vitória). */
  private readonly errStreak = new Map<string, number>();
  /** Colegas visitando este escritório (meta.guests): bonecos com crachá que andam e conhecem as salas. */
  readonly guests = new Map<string, Character>();
  /** Visita ao escritório de um par (SimMode.visit). */
  readonly visit: boolean;
  /** Visita: o meu personagem (fora de `chars`: nem snapshot, nem vida social, nem lugar reservado). */
  visitor: Character | null = null;
  /** Visita: para onde o teclado manda o visitante. */
  visitorIntent: VisitorIntent = { ...NO_INTENT };
  /** Visita: as luzes do prédio (aplicadas a cada snapshot e a cada segundo). */
  visitLight: VisitLight = 'live';
  /** O Gestor (o boneco da pessoa; fora de `chars`: nem snapshot de agentes, nem vida social). */
  manager: Character | null = null;
  private managerSig = '';
  /** Último `mail.seq` visto (-1 = ainda não viu: os e-mails de antes de abrir a página não voam). */
  private managerSeq = -1;
  /** E-mails já mostrados (id -> estado), para animar só o novo ou o recém-entregue. */
  private readonly managerSeen = new Map<string, MailBrief['state']>();
  /** E-mails esperando o Gestor mandar (o envelope sai um por vez). */
  private readonly managerOutbox: MailBrief[] = [];
  private managerNextAt = 0;

  /** `storage` das carteiras: null = só em memória (o timelapse não mexe nas moedinhas de verdade). */
  constructor(
    private readonly art: ArtModule,
    private readonly options: () => WorldOptions,
    storage: StorageLike | null = browserStorage(),
    mode: SimMode = {},
  ) {
    this.visit = !!mode.visit;
    this.social = new Social(this, storage);
    this.building = assembleBuilding(columnsFor([]), [], 0);
    this.finder = new PathFinder(this.building.grid);
    this.spots.setSpots(this.building.spots);
    for (const s of this.spots.ofKind('elevator')) this.elevators.push(new Elevator(this.elevators.length, s.id));
  }

  // =================================================================== dispensados

  /** O personagem não deve aparecer: dispensado pelo usuário ou forçado pela depuração. */
  private away(id: string): boolean {
    return this.forcedOffline.has(id) || this.dismissed.has(id);
  }

  /**
   * Agentes dispensados (ids já com os subagentes; ver ui/dismiss.ts). Quem entra sai do escritório pelo elevador e
   * quem sai volta na próxima carga; a sala sem ninguém à vista some junto.
   */
  setDismissed(ids: readonly string[]): void {
    const next = new Set(ids);
    if (next.size === this.dismissed.size && [...next].every((id) => this.dismissed.has(id))) return;
    this.dismissed = next;
    // O snapshot atual, reaplicado: quem foi dispensado vai embora, quem voltou entra e as salas acompanham.
    if (this.lastSnapshot) this.applySnapshot(this.lastSnapshot, this.now);
  }

  /** Salas cujos agentes estão todos dispensados (ninguém mais à vista nelas). */
  private syncDismissedRooms(snap: OfficeSnapshot): void {
    this.dismissedRooms = new Set();
    if (!this.dismissed.size) return;
    const empty = new Set<string>();
    const busy = new Set<string>();
    for (const a of snap.agents) {
      if (this.dismissed.has(a.id)) empty.add(a.roomId);
      else if (a.status !== 'offline' && a.status !== 'done') busy.add(a.roomId);
    }
    for (const id of empty) if (!busy.has(id)) this.dismissedRooms.add(id);
  }

  // =================================================================== snapshot

  applySnapshot(input: OfficeSnapshot, now: number): void {
    let snap = this.injected.rooms.length || this.injected.agents.length ? { ...input, rooms: [...input.rooms, ...this.injected.rooms], agents: [...input.agents, ...this.injected.agents] } : input;
    if (this.agentPatches.size) {
      const patches = this.agentPatches;
      snap = { ...snap, agents: snap.agents.map((a) => (patches.has(a.id) ? { ...a, ...patches.get(a.id) } : a)) };
    }
    this.lastSnapshot = input;
    this.now = now;
    this.syncDismissedRooms(snap);
    const first = !this.initialized;
    this.initialized = true;
    this.accounts = new Map(snap.accounts.map((a) => [a.id, { short: a.short, color: a.color, name: a.name, ...(a.provider && a.provider !== 'claude' ? { provider: a.provider } : {}) }]));

    // ---- salas
    let layoutDirty = false;
    const listed = new Set<string>();
    // na ordem de chegada (slot do servidor): na carga inicial as salas ocupam as vagas 0, 1, 2... nessa ordem
    for (const r of [...snap.rooms].sort((a, b) => a.slot - b.slot)) {
      if (this.hiddenRooms.has(r.id) || this.dismissedRooms.has(r.id)) continue;
      listed.add(r.id);
      const rs = this.rooms.get(r.id);
      if (!rs) {
        this.createRoom(r, first, now);
        layoutDirty = true;
        continue;
      }
      if (rs.info.name !== r.name || rs.info.seed !== r.seed) rs.version++;
      if (r.area && JSON.stringify(rs.info.area) !== JSON.stringify(r.area)) {
        // a área mudou (móveis, tipo ou sala dupla): refaz o layout no lugar (outra vaga se agora ocupa duas)
        if (spanOf(r) !== spanOf(rs.info)) rs.slot = spanOf(r) === 2 ? this.freeSlot(2, rs) : rs.slot;
        rs.theme = typeTheme(this.baseTheme(rs.seed), r.area.type);
        rs.layout = this.layoutFor(r, rs.slot, rs.seed, rs.theme);
        rs.version++;
        layoutDirty = true;
      }
      rs.info = r;
      if (!rs.listed) {
        rs.listed = true;
        rs.readyToDismantleAt = 0;
        if (rs.phase === 'dismantling') rs.rebuild(now);
      }
    }
    for (const rs of this.rooms.values()) {
      if (!listed.has(rs.id) && rs.listed) {
        rs.listed = false;
        rs.unlistedAt = now;
      }
    }
    if (layoutDirty) this.relayout();
    this.roomFx.sync(snap.rooms, input.serverTime, now);

    // ---- agentes
    const seen = new Set<string>();
    const fresh: Character[] = [];
    for (const a of snap.agents) {
      seen.add(a.id);
      const ch = this.chars.get(a.id);
      if (ch) {
        this.updateAgent(ch, a, now);
        this.social.syncAgent(ch, a, now, true);
        continue;
      }
      if (a.status === 'offline' || this.away(a.id) || this.hiddenRooms.has(a.roomId) || this.dismissedRooms.has(a.roomId)) continue;
      // subagente que nunca vimos trabalhar e já terminou, ou cujo pai está indo embora: não entra
      if (a.status === 'done') continue;
      if (a.kind === 'sub' && a.parentId) {
        const parent = this.chars.get(a.parentId);
        if (parent && (parent.leaving || parent.gone)) continue;
      }
      const nc = this.spawn(a, first, now);
      if (nc) {
        fresh.push(nc);
        // chegou ao escritório: carteira com o saldo inicial (tarefas já concluídas pagas em silêncio)
        this.social.syncAgent(nc, a, now, false);
      }
    }
    for (const ch of this.chars.values()) {
      if (!seen.has(ch.id) && !ch.leaving && ch.missingSince === null) ch.missingSince = now;
    }
    // modos (depois de todos existirem, para subagentes acharem o pai)
    for (const ch of fresh) {
      ch.mode = this.modeOf(ch);
      this.refreshShell(ch, now);
    }
    if (first) {
      // quem trabalha/espera senta primeiro; ociosos depois (assim nenhuma sala fica vazia)
      const seated = new Set<string>();
      const order = [...fresh].sort((a, b) => Number(a.mode === 'idle') - Number(b.mode === 'idle'));
      for (const ch of order) this.placeInitial(ch, now, seated);
    }
    if (!this.visit) this.syncManager(snap, now, first);
    if (!this.visit) this.syncGuests(snap.meta.guests, now);
    this.refreshRoomInfo();
    // visita: na entrada, as luzes já como o prédio está (apagado entra escuro, sem a luz se apagando)
    if (this.visit) this.applyVisitLight(now, first);
  }

  /** Reaplica o último snapshot (depuração). */
  reapply(now: number): void {
    if (this.lastSnapshot) this.applySnapshot(this.lastSnapshot, now);
  }

  /** Tema sorteado pela semente (o da arte, ou o reserva se ela falhar). */
  private baseTheme(seed: number): RoomTheme {
    try {
      return this.art.roomTheme(seed) ?? FALLBACK_THEME;
    } catch {
      return FALLBACK_THEME;
    }
  }

  private createRoom(r: RoomInfo, first: boolean, now: number): RoomState {
    let theme = this.baseTheme(r.seed);
    // a primeira vaga livre do prédio (o slot do servidor só dá a ordem de chegada)
    const slot = this.freeSlot(spanOf(r));
    if (r.area) theme = typeTheme(theme, r.area.type);
    const layout = this.layoutFor(r, slot, r.seed, theme);
    // a sala do Gestor fica sempre acesa (ele mora lá)
    const rs = new RoomState(r, theme, layout, first ? 'ready' : 'building', now, first || r.area?.type === 'manager' || r.area?.type === 'meeting', slot);
    this.rooms.set(r.id, rs);
    return rs;
  }

  /** Layout de uma sala: área do escritório montável (shared/office.ts) ou sala de projeto. */
  private layoutFor(info: RoomInfo, slot: number, seed: number, theme: RoomTheme): AreaLayout {
    return info.area ? layoutArea({ id: info.id, slot, seed, area: info.area }, theme) : layoutProjectRoom({ id: info.id, slot, seed }, theme);
  }

  /** Menor vaga sem sala (contando as que ainda estão desmontando); sala dupla precisa também da vaga ao lado. */
  private freeSlot(span = 1, except?: RoomState): number {
    const used = new Set<number>();
    for (const r of this.rooms.values()) {
      if (r.phase === 'gone' || r === except) continue;
      used.add(r.slot);
      if (spanOf(r.info) === 2) used.add(r.slot + 2);
    }
    let slot = 0;
    while (used.has(slot) || (span === 2 && used.has(slot + 2))) slot++;
    return slot;
  }

  private updateAgent(ch: Character, a: AgentInfo, now: number): void {
    const prevStatus = ch.info.status;
    const hadShells = !!ch.info.shells?.length;
    const prevLook = lookSig(ch.info);
    ch.info = a;
    if (lookSig(a) !== prevLook) {
      try {
        ch.appearance = this.art.appearanceFromSeed(a.seed, { look: a.look, sub: a.kind === 'sub', parts: a.parts });
      } catch {
        // Arte com problema: fica a aparência que já estava.
      }
    }
    ch.missingSince = null;
    if (a.roomId !== ch.roomId && !ch.leaving) {
      if (ch.homeSpot) this.spots.release(ch.homeSpot, ch.id);
      ch.homeSpot = null;
      ch.roomId = a.roomId;
      this.interrupt(ch);
    }
    const act = a.activity;
    if (act && act.id !== ch.lastActivityId) {
      const firstSeen = ch.lastActivityId === null;
      ch.lastActivityId = act.id;
      if (!firstSeen) {
        ch.activityChangedAt = now;
        if (act.kind === 'done') ch.setIcon('check', 2600, now);
        if (act.kind === 'error') ch.setIcon('sweat', 2200, now);
        if (act.kind === 'error') this.reactStruggle(ch, true, now);
        else if (act.kind === 'write' || act.kind === 'done' || act.kind === 'run' || act.kind === 'test') this.reactStruggle(ch, false, now);
        if (act.kind === 'delegate' && ch.info.kind === 'main' && a.status === 'working') this.planDelegate(ch, now);
        // pedido atendido: moedinhas pelo trabalho
        if (act.kind === 'done' && ch.info.kind === 'main') this.social.turnDone(ch, now);
        if (act.kind === 'done' && ch.info.kind === 'main') this.onMainDone(ch, act, now);
      }
    }
    // fim de um shell: comemora ou lamenta (uma vez por notificação)
    const sd = latestShellDone(a);
    if (sd && sd.at > ch.shellDoneAt) {
      ch.shellDoneAt = sd.at;
      this.reactShellDone(ch, !sd.error, now);
    }
    // shells mudam sem mudar o status (ex.: comando em primeiro plano começou/terminou)
    if (prevStatus !== a.status || hadShells || !!a.shells?.length || ch.mode === 'shell' || this.away(ch.id)) this.refreshMode(ch);
    this.refreshShell(ch, now);
  }

  /** Recalcula o modo e interrompe o plano se mudou. */
  private refreshMode(ch: Character): void {
    if (ch.leaving) return;
    const mode = this.modeOf(ch);
    if (mode === ch.mode) return;
    const prev = ch.mode;
    ch.mode = mode;
    if (prev === 'idle' && mode !== 'idle') ch.nextOutingAt = 0;
    if (ch.icon === 'zzz') ch.setIcon(null, 0, this.now);
    this.refreshShell(ch, this.now);
    // numa roda, ocioso <-> esperando shell não muda nada (segue na roda)
    if (ch.gathering && (mode === 'idle' || mode === 'shell') && (prev === 'idle' || prev === 'shell')) return;
    // o trabalho chamou no meio de uma roda: avisa a turma antes de sair
    if (ch.gathering) this.social.calledAway(ch, prev, this.now);
    // comemoração/lamento do fim de um shell em andamento: termina (curta, volta à mesa) e o
    // planejador segue o modo novo; ir embora não espera
    if (this.now < ch.reactUntil && mode !== 'leave' && mode !== 'deliver') return;
    ch.reactUntil = 0;
    this.interrupt(ch);
  }

  private modeOf(ch: Character): Mode {
    const a = ch.info;
    if (ch.leaving) return 'leave';
    const parent = a.parentId ? this.chars.get(a.parentId) : undefined;
    const parentGone = !!parent && (parent.leaving || parent.gone);
    const missing = ch.missingSince !== null && this.now - ch.missingSince >= MISSING_DEBOUNCE_MS;
    const offline = this.away(ch.id);
    if (a.kind === 'sub' && a.status === 'done' && !ch.delivered && !offline && !parentGone) return 'deliver';
    const m = modeFor(offline ? 'offline' : a.status, { kind: a.kind, missing, parentGone, shells: a.shells, now: this.now });
    if (m === 'deliver' && ch.delivered) return 'leave';
    return m;
  }

  // =================================================================== espera de shell

  /** Atualiza início/quantidade/rótulo da espera de shell (no snapshot e quando o modo muda). */
  private refreshShell(ch: Character, now: number): void {
    if (ch.mode !== 'shell') {
      ch.shellSince = 0;
      ch.shellCount = 0;
      ch.shellStage = null;
      ch.shellEnteredAt = 0;
      return;
    }
    const a = ch.info;
    if (!ch.shellEnteredAt) ch.shellEnteredAt = now;
    // relógios do servidor e do navegador podem divergir um pouco: nunca "no futuro"
    ch.shellSince = Math.min(now, shellWaitSince(a));
    ch.shellCount = Math.max(1, countShells(a.shells, a.status !== 'shell'));
    const label = shellLabel(a);
    if (label !== ch.shellLabel) {
      ch.shellLabel = label;
      ch.shellTextKey = -1;
    }
    // visita: nenhum tempo veio do par, então a gag não escala (sem pipoca, giro, teia nem cochilo)
    ch.shellStage = this.visit ? null : shellStage(now - ch.shellSince);
  }

  /**
   * Um shell terminou (Activity 'ShellDone'): sucesso -> levanta e comemora com confete e ⭐;
   * falha/morto -> nuvenzinha de chuva ('storm') e ombros caídos. Depois segue o status atual.
   */
  private reactShellDone(ch: Character, ok: boolean, now: number): void {
    if (ch.leaving || ch.mode === 'leave' || ch.mode === 'deliver') return;
    ch.setIcon(ok ? 'star' : 'storm', ok ? CHEER_MS : SULK_MS, now);
    if (ok) this.pushEffect({ kind: 'confetti', charId: ch.id, at: now });
    // só encena na própria mesa e parado; andando/passeando fica só o ícone (e o confete)
    const home = this.spots.get(ch.homeSpot);
    if (!home || ch.atSpot !== home.id || ch.step || ch.queue.length || ch.gathering) return;
    if (ok) {
      ch.reactUntil = now + CHEER_MS + 2 * ENTER_MS + 200;
      if (home.seated) ch.queue.push({ t: 'exit' });
      ch.queue.push({ t: 'act', pose: 'stretch', ms: CHEER_MS * 0.55 }, { t: 'act', pose: 'raise_hand', ms: CHEER_MS * 0.45 });
      if (home.seated) ch.queue.push({ t: 'enter', spot: home.id });
    } else {
      // cabeça baixa, desanimado, sem sair da cadeira
      ch.reactUntil = now + SULK_MS;
      ch.queue.push({ t: 'act', pose: home.seated ? 'sleep' : 'stand', ms: SULK_MS });
    }
  }

  /** Lance do futebol da TV agora (para a torcida comemorar junto com o "GOL" da tela). */
  footballLance(t: number): { lance: number; progress: number; right: boolean; period: number; goalAt: number } | null {
    try {
      return this.art.footballLance?.(t, PROGRAM_SEED.futebol) ?? null;
    } catch {
      return null;
    }
  }

  /** Pede um efeito visual ao render (confete, moedinhas, brilho). */
  pushEffect(e: WorldEffect): void {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    this.effects.push(e);
  }

  // =================================================================== nascimento e posicionamento

  private spawn(a: AgentInfo, first: boolean, now: number): Character | null {
    let appearance;
    try {
      appearance = this.art.appearanceFromSeed(a.seed, { look: a.look, sub: a.kind === 'sub', parts: a.parts });
    } catch {
      return null;
    }
    const ch = new Character(a, appearance);
    ch.lastActivityId = a.activity?.id ?? null;
    ch.shellDoneAt = latestShellDone(a)?.at ?? 0;
    this.chars.set(a.id, ch);
    if (first) return ch;
    // chegada pelo elevador
    const el = this.pickElevator(ch);
    const spot = this.spots.get(el.spotId)!;
    ch.placeAtTile(spot.tx, spot.ty);
    ch.x = spot.x;
    ch.y = spot.y - 6;
    ch.dir = 'down';
    ch.alpha = 0;
    ch.inside = true;
    ch.arriving = true;
    ch.hiddenUntil = el.reserveAppear(now);
    // subagentes disparados juntos não saem do elevador no mesmo instante
    if (a.kind === 'sub') ch.hiddenUntil += Math.floor(ch.rng() * 600);
    ch.queue.push({ t: 'elevOut', elev: el.index, phase: 0 });
    return ch;
  }

  /**
   * Carga inicial: todos começam no lugar natural (a própria mesa), sem ninguém "parado no
   * corredor". Só uma minoria dos ociosos de verdade (parados há um tempo, sem cochilar) aparece
   * num sofá/poltrona/puff/café — nunca em banco de corredor ou banheiro, e nunca esvaziando a sala.
   */
  private placeInitial(ch: Character, now: number, roomsSeated: Set<string>): void {
    this.assignHome(ch);
    const home = this.spots.get(ch.homeSpot);
    // primeiro passeio só depois de alguns segundos: a carga inicial mostra todos no lugar
    ch.nextOutingAt = now + INITIAL_OUTING_DELAY_MS + idleSitMs(ch.rng, this.options().liveliness) * ch.rng();
    const relaxing =
      ch.mode === 'idle' &&
      !!home &&
      roomsSeated.has(ch.roomId) &&
      now - ch.info.statusSince >= INITIAL_LOUNGE_MIN_IDLE_MS &&
      !isLongIdle(ch.info.status, ch.info.statusSince, now) &&
      ch.rng() < INITIAL_LOUNGE_SHARE;
    if (relaxing) {
      const seat = this.randomFree(INITIAL_LOUNGE_SEATS, ch);
      if (seat && this.spots.reserve(seat.id, ch.id)) {
        ch.tempSpots.push(seat.id);
        this.snapTo(ch, seat);
        const held = seat.kind === 'cafe_seat' ? 'coffee' : 'none';
        ch.queue.push({ t: 'act', pose: 'sit', held, ms: between(ch.rng, 4000, 14000) }, { t: 'exit' }, { t: 'do', fn: () => this.releaseTemp(ch) });
        return;
      }
    }
    if (home) {
      this.snapTo(ch, home);
      roomsSeated.add(ch.roomId);
    } else this.placeOverflow(ch);
  }

  /** Sem lugar reservado: em pé dentro da própria sala (se ela existe) ou na recepção. */
  private placeOverflow(ch: Character): void {
    const room = this.rooms.get(ch.roomId);
    const t = room && room.present ? this.overflowTile(ch, room) : null;
    ch.standTile = t;
    const p = t ?? this.lobbyTile(ch);
    ch.placeAtTile(p.x, p.y);
  }

  private snapTo(ch: Character, s: SpotDef): void {
    ch.tx = s.tx;
    ch.ty = s.ty;
    ch.x = s.x;
    ch.y = s.y;
    ch.dir = s.dir;
    ch.atSpot = s.id;
    ch.seated = !!s.seated;
    ch.sortY = s.sortY ?? null;
  }

  /** Reserva mesa (ou banqueta/ponto em pé) na sala do personagem. */
  private assignHome(ch: Character): void {
    if (ch.homeSpot && this.spots.get(ch.homeSpot) && this.spots.ownerOf(ch.homeSpot) === ch.id) return;
    ch.homeSpot = null;
    const room = this.rooms.get(ch.roomId);
    if (!room || !room.present) return;
    const seat = chooseSeat(room.layout.spots, (id) => this.spots.isFree(id, ch.id), ch.info.kind);
    if (seat && this.spots.reserve(seat.id, ch.id)) ch.homeSpot = seat.id;
  }

  private pickElevator(ch: Character): Elevator {
    let best = this.elevators[0];
    for (const e of this.elevators) if (e.load < best.load || (e.load === best.load && ch.rng() < 0.5)) best = e;
    return best;
  }

  // =================================================================== layout

  /** Recalcula o prédio (largura, grade, spots) a partir das salas presentes. */
  relayout(force = false): void {
    const present = [...this.rooms.values()].filter((r) => r.present);
    let cols = columnsFor(present.flatMap((r) => (spanOf(r.info) === 2 ? [r.slot, r.slot + 2] : [r.slot])));
    const cur = this.building.cols;
    if (cols < cur && !force) {
      // só encolhe quando ninguém está na faixa que vai sumir
      const limit = cols * COL_W * TILE;
      if ([...this.chars.values()].some((c) => !c.gone && c.x >= limit - TILE)) {
        cols = cur;
        this.shrinkPending = true;
      } else this.shrinkPending = false;
    } else this.shrinkPending = false;
    const building = assembleBuilding(
      cols,
      present.map((r) => r.layout),
      this.layoutVersion + 1,
    );
    this.building = building;
    this.layoutVersion++;
    this.finder.setGrid(building.grid);
    const lost = this.spots.setSpots(building.spots);
    for (const { owner } of lost) {
      const ch = this.chars.get(owner) ?? (owner === MANAGER_ID ? this.manager : undefined);
      if (!ch) continue;
      if (ch.homeSpot && !this.spots.get(ch.homeSpot)) ch.homeSpot = null;
      ch.tempSpots = ch.tempSpots.filter((s) => this.spots.get(s));
    }
    for (const ch of this.manager ? [...this.chars.values(), this.manager] : this.chars.values()) {
      if (ch.atSpot && !this.spots.get(ch.atSpot)) {
        ch.atSpot = null;
        ch.seated = false;
        ch.sortY = null;
      }
      // caminhos em andamento são recalculados a partir do tile atual; destino que deixou de existir (o
      // prédio encolheu e levou o bebedouro do corredor, a sala foi desmontada) invalida o plano: sem isto o
      // passo não acharia caminho e teletransportaria o personagem para fora do prédio
      let stale = false;
      for (const s of ch.step ? [ch.step, ...ch.queue] : ch.queue) {
        if (s.t !== 'go') continue;
        s.path = undefined;
        if (!this.building.grid.nearestWalkable(s.tx, s.ty, 4)) stale = true;
      }
      if (stale) this.interrupt(ch);
      if (!this.building.grid.walkable(ch.tx, ch.ty) && !ch.atSpot && !ch.inside) {
        const n = this.building.grid.nearestWalkable(ch.tx, ch.ty);
        if (n) {
          ch.tx = n.x;
          ch.ty = n.y;
        }
      }
    }
  }

  // =================================================================== atualização por frame

  update(dt: number, now: number): void {
    this.now = now;
    for (const e of this.elevators) e.update(dt, now);
    this.updateRooms(now);
    this.social.update(now);
    if (this.roomFx.active.size) this.roomFx.update(this, now);
    if (this.partyFood.length) this.servePartyFood(now);
    this.checkMeetings(now);
    this.ambient(now);
    for (const ch of this.chars.values()) {
      if (ch.missingSince !== null && !ch.leaving && now - ch.missingSince >= MISSING_DEBOUNCE_MS) this.refreshMode(ch);
      this.runCharacter(ch, dt, now);
    }
    if (this.visitor) this.runVisitor(this.visitor, dt, now);
    if (this.manager) this.runManager(this.manager, dt, now);
    for (const [id, g] of this.guests) {
      this.runGuest(g, dt, now);
      if (g.gone) {
        for (const e of this.elevators) e.release(g.id, now);
        this.guests.delete(id);
      }
    }
    for (const [id, ch] of this.chars) {
      if (ch.gone) {
        this.spots.releaseAll(id);
        this.chars.delete(id);
      }
    }
    if (now >= this.nextHousekeeping) {
      this.nextHousekeeping = now + 1000;
      this.housekeeping(now);
    }
  }

  /** Verificações de baixa frequência (pai saindo, salas sem dono, encolher prédio). */
  private housekeeping(now: number): void {
    for (const ch of this.chars.values()) {
      if (ch.info.kind === 'sub' && !ch.leaving) this.refreshMode(ch);
      // comando em primeiro plano passou dos 10 s (ou a espera acabou): muda de modo sem snapshot novo
      else if (!ch.leaving && (ch.mode === 'shell' || (ch.info.status === 'working' && ch.info.shells?.length))) this.refreshMode(ch);
      if (ch.mode === 'idle' && this.longIdle(ch, now) && ch.atSpot === ch.homeSpot && ch.pose === 'sleep' && ch.icon !== 'zzz') {
        ch.setIcon('zzz', 1e12, now);
      }
    }
    if (this.shrinkPending) this.relayout();
    this.social.housekeeping(now);
    for (const [id, until] of this.machineUntil) if (until < now) this.machineUntil.delete(id);
    this.refreshRoomInfo();
    if (this.visit) this.applyVisitLight(now);
  }

  private updateRooms(now: number): void {
    let dirty = false;
    const statuses = new Map<string, AgentStatus[]>();
    for (const ch of this.chars.values()) {
      if (ch.leaving || ch.gone) continue;
      const list = statuses.get(ch.roomId);
      if (list) list.push(ch.info.status);
      else statuses.set(ch.roomId, [ch.info.status]);
    }
    for (const room of this.rooms.values()) {
      room.setActivity(roomActivity(statuses.get(room.id) ?? []), now);
      if (room.phase === 'building' && room.progress(now) >= 1) room.setPhase('ready', now);
      if (room.phase === 'dismantling' && room.progress(now) >= 1) {
        room.setPhase('gone', now);
        dirty = true;
      }
      if (!room.listed && (room.phase === 'ready' || room.phase === 'building')) {
        const occupants = this.occupants(room);
        // segurança: sala sem ninguém e luz acesa sem ninguém para apagar
        if (occupants === 0 && room.lightOn && !this.switchClaimValid(room) && now - room.unlistedAt > 2500) room.setLight(false, now);
        const ok = canDismantle({ listed: room.listed, occupants, lightOn: room.lightOn, dark: room.light(now) <= 0.01, unlistedForMs: now - room.unlistedAt }, 0);
        if (!ok) room.readyToDismantleAt = 0;
        else if (!room.readyToDismantleAt) room.readyToDismantleAt = now;
        else if (now - room.readyToDismantleAt >= DISMANTLE_DELAY_MS) room.setPhase('dismantling', now);
      }
    }
    for (const [id, room] of this.rooms) {
      if (room.phase === 'gone') {
        this.rooms.delete(id);
        dirty = true;
      }
    }
    if (dirty) this.relayout();
    this.compact(now);
  }

  // =================================================================== mudança de sala

  /**
   * Sem buracos entre as salas: quando uma vaga fica livre antes da última sala (um terminal fechou e a
   * sala foi desmontada), a sala mais distante se muda para ela depois de COMPACT_DELAY_MS. Uma sala por
   * vez, só sala pronta e com a sessão aberta; o prédio encolhe quando o endereço antigo é desmontado.
   */
  private compact(now: number): void {
    const free = this.freeSlot();
    let far: RoomState | null = null;
    for (const r of this.rooms.values()) {
      if (r.slot > free && !r.ghost && r.listed && r.phase === 'ready' && spanOf(r.info) === 1 && (!far || r.slot > far.slot)) far = r;
    }
    if (!far) {
      this.gapSince = 0;
      return;
    }
    if (!this.gapSince) this.gapSince = now;
    if (now - this.gapSince < COMPACT_DELAY_MS) return;
    this.gapSince = 0;
    this.moveRoom(far, free, now);
  }

  /**
   * Muda a sala para outra vaga: ela é construída de novo lá (apagada; o primeiro a chegar acende a luz)
   * e o endereço antigo vira uma sala fantasma que espera esvaziar, apaga e é desmontada. Os lugares
   * mantêm os ids (cada um continua com a sua mesa, agora na sala nova); quem está sentado ou a caminho
   * de um lugar da sala passa a usar o lugar equivalente da fantasma, levanta dali e vai andando.
   */
  moveRoom(room: RoomState, slot: number, now: number): void {
    const before = room.layout;
    const ghostId = `${room.id}#mudança${++this.moveSeq}`;
    const ghostLayout = this.layoutFor({ ...room.info, id: ghostId }, room.slot, room.seed, room.theme);
    const ghost = new RoomState({ ...room.info, id: ghostId, seed: room.seed }, room.theme, ghostLayout, 'ready', now, false, room.slot);
    ghost.ghost = true;
    ghost.listed = false;
    ghost.unlistedAt = now;
    ghost.lightOn = room.lightOn;
    ghost.lightAt = room.lightAt;
    this.rooms.set(ghostId, ghost);
    // o layout é determinístico pela semente: o i-ésimo lugar da fantasma é o i-ésimo da sala antiga
    const alias = new Map<string, string>();
    before.spots.forEach((s, i) => {
      const g = ghostLayout.spots[i];
      if (g && g.kind === s.kind) alias.set(s.id, g.id);
    });

    room.slot = slot;
    room.layout = this.layoutFor(room.info, slot, room.seed, room.theme);
    room.setPhase('building', now);
    room.lightOn = false;
    room.lightAt = -1e9;
    room.switchClaim = null;
    room.readyToDismantleAt = 0;
    room.version++;
    this.relayout();
    // os lugares da fantasma não são de ninguém (nenhum passeio ou roda vai parar lá)
    for (const s of ghostLayout.spots) this.spots.reserve(s.id, GHOST_OWNER);

    for (const ch of this.chars.values()) {
      if (ch.gone) continue;
      let touched = false;
      if (ch.atSpot && alias.has(ch.atSpot)) {
        ch.atSpot = alias.get(ch.atSpot)!;
        touched = true;
      }
      // a caminho de um lugar, do interruptor ou de um canto da sala antiga: o plano fica velho (o passo que não
      // pode ser interrompido termina no endereço antigo: senta na fantasma, mexe na luz da fantasma)
      for (const step of ch.step ? [ch.step, ...ch.queue] : ch.queue) {
        if (step.t === 'enter' && alias.has(step.spot)) {
          step.spot = alias.get(step.spot)!;
          touched = true;
        } else if (step.t === 'switch' && step.room === room.id) {
          step.room = ghostId;
          touched = true;
        } else if (step.t === 'go' && inRect(before.rect, step.tx, step.ty)) touched = true;
      }
      if (ch.tempSpots.some((id) => alias.has(id))) touched = true;
      if (touched || (ch.roomId === room.id && ch.standTile) || inRect(before.rect, ch.tx, ch.ty)) {
        ch.standTile = null;
        this.interrupt(ch);
      }
    }
  }

  private switchClaimValid(room: RoomState): boolean {
    if (!room.switchClaim) return false;
    const c = this.chars.get(room.switchClaim);
    if (!c || c.gone) {
      room.switchClaim = null;
      return false;
    }
    return true;
  }

  /** Personagens associados à sala (não saindo) + qualquer um fisicamente dentro dela. */
  occupants(room: RoomState, except?: string): number {
    let n = 0;
    for (const c of this.chars.values()) {
      if (c.gone || c.id === except) continue;
      if ((c.roomId === room.id && !c.leaving) || inRect(room.layout.rect, c.tx, c.ty)) n++;
    }
    return n;
  }

  /** Quantos estão fisicamente dentro do retângulo da sala. */
  private physicallyInside(room: RoomState, except?: string): number {
    let n = 0;
    for (const c of this.chars.values()) if (!c.gone && c.id !== except && inRect(room.layout.rect, c.tx, c.ty)) n++;
    return n;
  }

  /** Contas presentes e quadro kanban de cada sala. */
  private refreshRoomInfo(): void {
    for (const room of this.rooms.values()) {
      const accs = new Set<string>();
      const board: RoomState['board'] = [];
      for (const c of this.chars.values()) {
        if (c.roomId !== room.id || c.leaving) continue;
        accs.add(c.info.account);
        if (c.info.kind === 'main') for (const t of c.info.tasks) if (board.length < 15) board.push({ status: t.status });
      }
      room.accounts = [...accs].sort();
      room.board = board;
    }
  }

  // =================================================================== execução dos passos

  private runCharacter(ch: Character, dt: number, now: number): void {
    // animação
    ch.animT += dt * 1000;
    ch.updateLane(dt);
    if (ch.icon && now >= ch.iconUntil) ch.icon = null;
    // "zzz" só enquanto dorme: quem levanta (uma roda chamou, festa na sala, um passeio) acordou, e o ícone não vai
    // junto. O cochilo na mesa de quem está ocioso há muito tempo não muda o modo, então ninguém mais o apagaria.
    if (ch.icon === 'zzz' && ch.pose !== 'sleep') ch.icon = null;
    if (ch.mode === 'shell' && ch.shellSince && !this.visit) ch.shellStage = shellStage(now - ch.shellSince);
    if (!ch.step) {
      if (ch.replan) {
        ch.replan = false;
        this.clearPlan(ch);
      }
      ch.step = ch.queue.shift() ?? null;
      ch.stepT = 0;
      ch.stepStarted = false;
    }
    if (ch.step) {
      const done = this.runStep(ch, ch.step, dt, now);
      ch.stepT += dt * 1000;
      if (done) {
        ch.step = null;
        if (ch.replan) {
          ch.replan = false;
          this.clearPlan(ch);
        }
      }
      return;
    }
    // fila vazia: decide o próximo plano ou descansa
    if (now >= ch.thinkAt) {
      const planned = this.think(ch, now);
      if (!planned) ch.thinkAt = now + 400;
    }
    if (!ch.step && !ch.queue.length) this.restPose(ch, now);
  }

  private runStep(ch: Character, s: Step, dt: number, now: number): boolean {
    const first = !ch.stepStarted;
    ch.stepStarted = true;
    switch (s.t) {
      case 'go':
        return this.stepGo(ch, s, dt);
      case 'enter': {
        const spot = this.spots.get(s.spot);
        if (!spot) return true;
        if (first) {
          ch.enterFrom = { x: ch.x, y: ch.y };
          if (spot.seated) ch.sortY = spot.sortY ?? null;
        }
        const k = Math.min(1, (ch.stepT + dt * 1000) / ENTER_MS);
        const from = ch.enterFrom ?? { x: ch.x, y: ch.y };
        ch.x = from.x + (spot.x - from.x) * k;
        ch.y = from.y + (spot.y - from.y) * k;
        if (k >= 1) {
          this.snapTo(ch, spot);
          ch.setPose(spot.seated ? 'sit' : 'stand', ch.held);
          return true;
        }
        return false;
      }
      case 'exit': {
        if (!ch.atSpot) return true;
        const spot = this.spots.get(ch.atSpot);
        if (!spot) {
          ch.atSpot = null;
          ch.seated = false;
          ch.sortY = null;
          return true;
        }
        const tx = spot.tx * TILE + FOOT_DX;
        const ty = spot.ty * TILE + FOOT_DY;
        if (first) ch.enterFrom = { x: ch.x, y: ch.y };
        const k = Math.min(1, (ch.stepT + dt * 1000) / ENTER_MS);
        const from = ch.enterFrom ?? { x: ch.x, y: ch.y };
        ch.x = from.x + (tx - from.x) * k;
        ch.y = from.y + (ty - from.y) * k;
        ch.seated = false;
        ch.setPose('stand', ch.held);
        if (k >= 1) {
          ch.atSpot = null;
          ch.sortY = null;
          ch.tx = spot.tx;
          ch.ty = spot.ty;
          return true;
        }
        return false;
      }
      case 'act': {
        if (first) {
          if (s.dir) ch.dir = s.dir;
          if (s.icon) ch.setIcon(s.icon, s.ms, now);
          if (s.machine) this.machineUntil.set(s.machine, now + s.ms);
        }
        ch.setPose(s.pose, s.held ?? 'none');
        return ch.stepT >= s.ms;
      }
      case 'until': {
        if (first && s.dir) ch.dir = s.dir;
        ch.setPose(s.pose ?? (ch.seated ? 'sit' : 'stand'), s.held ?? ch.held);
        if (ch.stepT >= s.maxMs) return true;
        return ch.stepT >= s.minMs && s.cond();
      }
      case 'elevOut':
        return this.stepElevOut(ch, s, dt, now);
      case 'elevIn':
        return this.stepElevIn(ch, s, dt, now);
      case 'stall':
        return this.stepStall(ch, s, dt, now);
      case 'switch':
        return this.stepSwitch(ch, s, now);
      case 'gather':
        return this.social.stepGather(ch, s.g, now);
      case 'do':
        s.fn();
        return true;
      case 'remove':
        ch.gone = true;
        return true;
    }
  }

  private findPath(sx: number, sy: number, gx: number, gy: number, out: number[]): boolean {
    const grid = this.building.grid;
    if (!grid.walkable(gx, gy)) {
      const n = grid.nearestWalkable(gx, gy, 4);
      if (!n) return false;
      gx = n.x;
      gy = n.y;
    }
    if (this.finder.find(sx, sy, gx, gy, out)) return true;
    const s = grid.nearestWalkable(sx, sy, 6);
    if (s && (s.x !== sx || s.y !== sy) && this.finder.find(s.x, s.y, gx, gy, out)) {
      out.unshift(s.x, s.y);
      return true;
    }
    return false;
  }

  private stepGo(ch: Character, s: Extract<Step, { t: 'go' }>, dt: number): boolean {
    if (!s.path) {
      s.path = [];
      s.i = 0;
      if (!this.findPath(ch.tx, ch.ty, s.tx, s.ty, s.path)) {
        // sem caminho (não deveria acontecer): teletransporta para não travar
        ch.placeAtTile(s.tx, s.ty);
        s.path.length = 0;
      }
    }
    const path = s.path;
    let budget = (s.run ? RUN_SPEED : WALK_SPEED) * ch.speedK * dt;
    let moved = false;
    while (budget > 0.0001) {
      let gx: number;
      let gy: number;
      const i = s.i ?? 0;
      if (i < path.length) {
        ch.tx = path[i];
        ch.ty = path[i + 1];
        gx = ch.tx * TILE + FOOT_DX;
        gy = ch.ty * TILE + FOOT_DY;
      } else if (s.fx !== undefined && s.fy !== undefined && !s.fine) {
        gx = s.fx;
        gy = s.fy;
      } else break;
      const dx = gx - ch.x;
      const dy = gy - ch.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.001) ch.dir = dirOf(dx, dy, ch.dir);
      if (d <= budget) {
        ch.x = gx;
        ch.y = gy;
        budget -= d;
        if (i < path.length) s.i = i + 2;
        else s.fine = true;
      } else {
        ch.x += (dx / d) * budget;
        ch.y += (dy / d) * budget;
        budget = 0;
      }
      moved = true;
    }
    const arrived = (s.i ?? 0) >= path.length && (s.fx === undefined || s.fine);
    if (arrived) {
      if (s.dir) ch.dir = s.dir;
      ch.setPose('stand', s.held ?? 'none');
      return true;
    }
    if (moved) ch.setPose(s.run ? 'run' : 'walk', s.held ?? 'none');
    return false;
  }

  private stepElevOut(ch: Character, s: Extract<Step, { t: 'elevOut' }>, dt: number, now: number): boolean {
    const el = this.elevators[s.elev] ?? this.elevators[0];
    const spot = this.spots.get(el.spotId)!;
    ch.dir = 'down';
    if (s.phase === 0) {
      ch.alpha = 0;
      ch.setPose('stand');
      if (now >= ch.hiddenUntil) {
        el.request(ch.id);
        s.phase = 1;
      }
      return false;
    }
    if (s.phase === 1) {
      ch.x = spot.x;
      ch.y = spot.y - 6;
      if (el.door >= 2.5) {
        ch.inside = false;
        ch.alpha = Math.min(1, ch.alpha + dt * 5);
        if (ch.alpha >= 1 && el.isOpen) s.phase = 2;
      }
      return false;
    }
    // sai do elevador até o tile da frente
    const gx = spot.tx * TILE + FOOT_DX;
    const gy = spot.ty * TILE + FOOT_DY;
    const dx = gx - ch.x;
    const dy = gy - ch.y;
    const d = Math.hypot(dx, dy);
    const step = WALK_SPEED * dt;
    ch.alpha = 1;
    if (d <= step) {
      ch.x = gx;
      ch.y = gy;
      ch.tx = spot.tx;
      ch.ty = spot.ty;
      el.release(ch.id, now);
      ch.setPose('stand');
      return true;
    }
    ch.x += (dx / d) * step;
    ch.y += (dy / d) * step;
    ch.setPose('walk');
    return false;
  }

  private stepElevIn(ch: Character, s: Extract<Step, { t: 'elevIn' }>, dt: number, now: number): boolean {
    const el = this.elevators[s.elev] ?? this.elevators[0];
    const spot = this.spots.get(el.spotId)!;
    if (s.phase === 0) {
      ch.dir = 'up';
      ch.setPose('stand');
      el.request(ch.id);
      if (el.isOpen) s.phase = 1;
      return false;
    }
    if (s.phase === 1) {
      const gx = spot.x;
      const gy = spot.y - 6;
      const dx = gx - ch.x;
      const dy = gy - ch.y;
      const d = Math.hypot(dx, dy);
      const step = WALK_SPEED * dt;
      ch.dir = 'up';
      if (d <= step) {
        ch.x = gx;
        ch.y = gy;
        s.phase = 2;
        ch.dir = 'down';
        ch.setPose('stand');
      } else {
        ch.x += (dx / d) * step;
        ch.y += (dy / d) * step;
        ch.setPose('walk');
      }
      return false;
    }
    ch.alpha = Math.max(0, ch.alpha - dt * 3.5);
    if (ch.alpha <= 0) {
      ch.inside = true;
      el.release(ch.id, now);
      return true;
    }
    return false;
  }

  private stepStall(ch: Character, s: Extract<Step, { t: 'stall' }>, dt: number, now: number): boolean {
    const spot = this.spots.get(s.spot);
    if (!spot) return true;
    const furn = spot.furnitureId ?? spot.id;
    const ax = spot.tx * TILE + FOOT_DX;
    const ay = spot.ty * TILE + FOOT_DY;
    if (s.phase === 0) {
      // entra pela porta (sobe um pouco) e some
      const dx = spot.x - ch.x;
      const dy = spot.y - ch.y;
      const d = Math.hypot(dx, dy);
      const step = WALK_SPEED * 0.8 * dt;
      ch.dir = 'up';
      ch.setPose('walk');
      if (d > step) {
        ch.x += (dx / d) * step;
        ch.y += (dy / d) * step;
      } else {
        ch.x = spot.x;
        ch.y = spot.y;
      }
      ch.alpha = Math.max(0, ch.alpha - dt * 4);
      if (d <= step && ch.alpha <= 0) {
        ch.inside = true;
        this.stallBusy.add(furn);
        s.phase = 1;
        ch.stallUntil = now + s.ms;
      }
      return false;
    }
    if (s.phase === 1) {
      if (now >= (ch.stallUntil ?? 0)) {
        s.phase = 2;
        this.stallBusy.delete(furn);
        ch.inside = false;
        ch.dir = 'down';
      }
      return false;
    }
    // sai da cabine
    const dx = ax - ch.x;
    const dy = ay - ch.y;
    const d = Math.hypot(dx, dy);
    const step = WALK_SPEED * 0.8 * dt;
    ch.alpha = Math.min(1, ch.alpha + dt * 4);
    ch.dir = 'down';
    ch.setPose('walk');
    if (d > step) {
      ch.x += (dx / d) * step;
      ch.y += (dy / d) * step;
      return false;
    }
    ch.x = ax;
    ch.y = ay;
    ch.alpha = 1;
    ch.tx = spot.tx;
    ch.ty = spot.ty;
    ch.setPose('stand');
    return true;
  }

  private stepSwitch(ch: Character, s: Extract<Step, { t: 'switch' }>, now: number): boolean {
    const room = this.rooms.get(s.room);
    if (!room) return true;
    const spot = room.layout.spots.find((p) => p.kind === 'switch');
    if (spot) ch.dir = spot.dir;
    if (s.phase === 0) {
      ch.setPose('use');
      if (ch.stepT >= 420) {
        s.phase = 1;
        const stillLast = !s.onlyIfLast || isLastInRoom(room.id, ch.id, this.chars.values());
        if (stillLast && (s.on ? room.present : true)) room.setLight(s.on, now);
      }
      return false;
    }
    ch.setPose('use');
    if (ch.stepT >= 700) {
      ch.setPose('stand');
      return true;
    }
    return false;
  }

  // =================================================================== planejamento

  /** Interrompe o plano atual (respeitando passos que precisam terminar). */
  interrupt(ch: Character): void {
    if (ch.step && !this.interruptible(ch.step)) {
      ch.replan = true;
      if (ch.step.t === 'stall' && ch.step.phase <= 1) ch.stallUntil = Math.min(ch.stallUntil ?? 0, this.now + 2000);
      return;
    }
    this.clearPlan(ch);
  }

  interruptible(s: Step): boolean {
    return s.t === 'go' || s.t === 'act' || s.t === 'until' || s.t === 'gather' || s.t === 'do';
  }

  /** Descarta a fila (e sai da roda, se estiver numa). */
  clearPlan(ch: Character): void {
    ch.queue.length = 0;
    ch.step = null;
    ch.thinkAt = 0;
    this.releaseTemp(ch);
    // o passo 'do' que soltaria o interruptor foi descartado junto com a fila: sem isto a reserva
    // vaza e ninguém mais acende (ou apaga) a luz da sala enquanto este personagem existir
    const room = this.rooms.get(ch.roomId);
    if (room && room.switchClaim === ch.id) room.switchClaim = null;
    if (ch.gathering) this.social.leave(ch, this.now);
    ch.chatUntil = 0;
  }

  releaseTemp(ch: Character): void {
    for (const id of ch.tempSpots) if (id !== ch.homeSpot) this.spots.release(id, ch.id);
    ch.tempSpots.length = 0;
  }

  reserveTemp(ch: Character, spot: SpotDef): boolean {
    if (!this.spots.reserve(spot.id, ch.id)) return false;
    ch.tempSpots.push(spot.id);
    return true;
  }

  /** Decide o próximo plano. Retorna true se planejou algo. */
  private think(ch: Character, now: number): boolean {
    if (ch.gone) return false;
    if (ch.mode === 'leave') return this.planLeave(ch, now);
    if (ch.mode === 'deliver') return this.planDeliver(ch, now);
    const room = this.rooms.get(ch.roomId);
    if (!room || !room.present) return this.planLobby(ch, room);
    this.assignHome(ch);
    if (!ch.homeSpot) return this.planOverflow(ch, room);
    ch.standTile = null;
    // sala apagada: o primeiro a chegar acende a luz
    if (!room.lightOn && room.phase !== 'dismantling' && !this.switchClaimValid(room)) {
      room.switchClaim = ch.id;
      const sw = room.layout.spots.find((p) => p.kind === 'switch');
      if (sw) {
        const steps: Step[] = [];
        this.pushLeave(ch, steps);
        steps.push(
          { t: 'go', tx: sw.tx, ty: sw.ty, fx: sw.x, fy: sw.y, dir: sw.dir, run: ch.mode === 'wait' },
          { t: 'until', cond: () => room.phase === 'ready', minMs: 0, maxMs: 6000, dir: sw.dir },
          { t: 'switch', room: room.id, on: true, phase: 0 },
          { t: 'do', fn: () => room.switchClaim === ch.id && (room.switchClaim = null) },
        );
        ch.queue.push(...steps);
        return true;
      }
    }
    if (ch.atSpot !== ch.homeSpot) return this.planGoHome(ch, now);
    if (ch.arriving) this.greet(ch, now);
    ch.arriving = false;
    if (ch.mode === 'idle' && !this.longIdle(ch, now)) {
      if (!ch.nextOutingAt) ch.nextOutingAt = now + idleSitMs(ch.rng, this.options().liveliness);
      if (now >= ch.nextOutingAt) {
        if (this.planOuting(ch, now)) return true;
        ch.nextOutingAt = now + idleSitMs(ch.rng, this.options().liveliness);
      }
    }
    // esperando um shell: só sai da mesa para uma roda (sozinho, fica na pipoca)
    if (ch.mode === 'shell') {
      if (!ch.nextSocialAt) ch.nextSocialAt = now + idleSitMs(ch.rng, this.options().liveliness) * 1.3;
      if (now >= ch.nextSocialAt) {
        ch.nextSocialAt = now + idleSitMs(ch.rng, this.options().liveliness) * 1.3;
        const p = personaOf(ch.info);
        if (this.social.hasCompany(ch, now) && ch.rng() < 0.5 + p.sociability * 0.4 && this.social.tryInitiate(ch, now, true)) return true;
      }
    }
    return false;
  }

  /** Levantar/sair do lugar atual antes de andar. */
  private pushLeave(ch: Character, steps: Step[]): void {
    if (ch.atSpot) steps.push({ t: 'exit' });
  }

  private planGoHome(ch: Character, now: number, held: 'none' | 'coffee' | 'water' = 'none'): boolean {
    const home = this.spots.get(ch.homeSpot);
    if (!home) return false;
    const steps: Step[] = [];
    this.pushLeave(ch, steps);
    const dist = Math.abs(home.tx - ch.tx) + Math.abs(home.ty - ch.ty);
    // quem acabou de chegar anda (a não ser que precise do usuário); depois corre se estiver longe
    const run = shouldRun(dist, ch.mode) && (!ch.arriving || ch.mode === 'wait');
    steps.push({ t: 'go', tx: home.tx, ty: home.ty, run, held }, { t: 'enter', spot: home.id });
    if (ch.mode === 'idle') steps.push({ t: 'do', fn: () => (ch.nextOutingAt = this.now + idleSitMs(ch.rng, this.options().liveliness)) });
    void now;
    ch.queue.push(...steps);
    return true;
  }

  /** Sem sala ainda (aguardando slot): espera na recepção. */
  private planLobby(ch: Character, room: RoomState | undefined): boolean {
    const t = this.lobbyTile(ch);
    ch.queue.push(
      { t: 'go', tx: t.x, ty: t.y },
      { t: 'until', cond: () => !!room && room.present, minMs: 800, maxMs: 4000, dir: 'down' },
    );
    return true;
  }

  /**
   * Sala lotada (todos os lugares reservados): trabalha em pé dentro da própria sala, num canto
   * livre, até vagar um lugar. Nunca fica rodando pela recepção.
   */
  private planOverflow(ch: Character, room: RoomState): boolean {
    const stay = ch.standTile && !ch.atSpot && ch.tx === ch.standTile.x && ch.ty === ch.standTile.y && this.overflowFree(ch.tx, ch.ty, ch);
    const t = stay ? ch.standTile : this.overflowTile(ch, room);
    if (!t) return this.planLobby(ch, room);
    ch.standTile = t;
    ch.arriving = false;
    const steps: Step[] = [];
    this.pushLeave(ch, steps);
    const r = room.layout.rect;
    // de frente para o meio da sala (onde estão as mesas)
    const dir: Dir = facing(t.x * TILE, t.y * TILE, (r.x + 5) * TILE, (r.y + 6) * TILE);
    if (t.x !== ch.tx || t.y !== ch.ty || ch.atSpot) {
      const dist = Math.abs(t.x - ch.tx) + Math.abs(t.y - ch.ty);
      steps.push({ t: 'go', tx: t.x, ty: t.y, dir, run: shouldRun(dist, ch.mode) });
    }
    // esperando um shell em pé: só a ampulheta (a pose de espera é sentada)
    const pose = ch.mode === 'wait' ? 'raise_hand' : ch.mode === 'work' ? 'read' : 'stand';
    const held = ch.mode === 'work' ? 'laptop' : 'none';
    steps.push({ t: 'until', cond: () => this.hasFreeSeat(room, ch), minMs: 1500, maxMs: 12_000, pose, held, dir });
    ch.queue.push(...steps);
    return true;
  }

  private hasFreeSeat(room: RoomState, ch: Character): boolean {
    return !!chooseSeat(room.layout.spots, (id) => this.spots.isFree(id, ch.id), ch.info.kind);
  }

  /** Tile livre para alguém ficar em pé (sem assento, sem spot e sem outra pessoa). */
  private overflowFree(x: number, y: number, ch: Character, busy = this.busyTiles(ch.id)): boolean {
    const grid = this.building.grid;
    if (grid.get(x, y) !== FREE || busy.has(y * grid.w + x)) return false;
    for (const s of this.spots.all()) if (s.tx === x && s.ty === y) return false;
    return true;
  }

  /** Melhor tile livre da sala para trabalhar em pé: junto a paredes/móveis, longe da porta. */
  private overflowTile(ch: Character, room: RoomState): { x: number; y: number } | null {
    const grid = this.building.grid;
    const r = room.layout.rect;
    const door = room.layout.door;
    const busy = this.busyTiles(ch.id);
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (let y = r.y + 2; y <= r.y + 10; y++) {
      for (let x = r.x + 1; x <= r.x + 14; x++) {
        if (!this.overflowFree(x, y, ch, busy)) continue;
        if (door && Math.abs(x - (door.x + door.w / 2 - 0.5)) <= 1.5 && Math.abs(y - (door.y + door.h / 2 - 0.5)) <= 2) continue;
        // de costas para uma parede/móvel parece natural; espremido entre dois móveis ou colado em
        // outra pessoa, não
        const solidAt = (dx: number, dy: number) => grid.get(x + dx, y + dy) === BLOCKED;
        let crowd = 0;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) if (busy.has((y + dy) * grid.w + x + dx)) crowd++;
        const backed = solidAt(0, -1) || solidAt(0, 1) ? 2 : solidAt(1, 0) || solidAt(-1, 0) ? 1 : 0;
        const squeezed = (solidAt(1, 0) && solidAt(-1, 0)) || (solidAt(0, 1) && solidAt(0, -1)) ? 3 : 0;
        const score = backed - squeezed - crowd * 3 - (Math.abs(x - ch.tx) + Math.abs(y - ch.ty)) * 0.05 + ch.rng() * 0.8;
        if (score > bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
    return best;
  }

  private lobbyTile(ch: Character): { x: number; y: number } {
    const reception = this.building.core.find((a) => a.id === RECEPTION_ID)!;
    const r = reception.rect;
    for (let k = 0; k < 20; k++) {
      const x = r.x + 2 + Math.floor(ch.rng() * 12);
      const y = r.y + 3 + Math.floor(ch.rng() * 7);
      if (this.building.grid.get(x, y) === 1) return { x, y };
    }
    return { x: r.x + 6, y: r.y + 9 };
  }

  private planDelegate(ch: Character, now: number): void {
    if (ch.step || ch.queue.length || ch.atSpot !== ch.homeSpot || !ch.homeSpot) return;
    const room = this.rooms.get(ch.roomId);
    const door = room?.layout.door;
    const dir: Dir = door ? facing(ch.x, ch.y, (door.x + door.w / 2) * TILE, (door.y + door.h / 2) * TILE) : 'down';
    const home = ch.homeSpot;
    ch.queue.push(
      { t: 'exit' },
      {
        // em pé, virado para a porta, "explicando" a tarefa a quem chega ('raise_hand' e ✋ ficam
        // reservados para quando o agente precisa do usuário)
        t: 'until',
        cond: () => ![...this.chars.values()].some((c) => c.info.parentId === ch.id && c.arriving),
        minMs: 2600,
        maxMs: 7500,
        pose: 'talk',
        held: 'none',
        dir,
      },
      { t: 'go', tx: ch.tx, ty: ch.ty },
      { t: 'enter', spot: home },
    );
    ch.setIcon('chat', 2600, now);
  }

  private planLeave(ch: Character, now: number): boolean {
    ch.leaving = true;
    ch.arriving = false;
    this.spots.releaseAll(ch.id);
    ch.homeSpot = null;
    ch.tempSpots.length = 0;
    if (ch.gathering) this.social.leave(ch, now);
    const steps: Step[] = [];
    this.pushLeave(ch, steps);
    const room = this.rooms.get(ch.roomId);
    if (room && room.present && room.lightOn && !this.switchClaimValid(room) && isLastInRoom(room.id, ch.id, this.chars.values())) {
      const sw = room.layout.spots.find((p) => p.kind === 'switch');
      if (sw) {
        room.switchClaim = ch.id;
        steps.push(
          { t: 'go', tx: sw.tx, ty: sw.ty, fx: sw.x, fy: sw.y, dir: sw.dir },
          { t: 'until', cond: () => this.physicallyInside(room, ch.id) === 0, minMs: 250, maxMs: 9000, dir: sw.dir },
          { t: 'switch', room: room.id, on: false, phase: 0, onlyIfLast: true },
          { t: 'do', fn: () => room.switchClaim === ch.id && (room.switchClaim = null) },
        );
      }
    }
    const el = this.pickElevator(ch);
    const es = this.spots.get(el.spotId)!;
    steps.push({ t: 'go', tx: es.tx, ty: es.ty, fx: es.tx * TILE + FOOT_DX + (es.x - (es.tx * TILE + FOOT_DX)) * 0.5, fy: es.ty * TILE + FOOT_DY - 2, dir: 'up' });
    steps.push({ t: 'elevIn', elev: el.index, phase: 0 }, { t: 'remove' });
    ch.queue.push(...steps);
    void now;
    return true;
  }

  private planDeliver(ch: Character, now: number): boolean {
    const parent = ch.info.parentId ? this.chars.get(ch.info.parentId) : undefined;
    if (!parent || parent.leaving || parent.gone) {
      ch.delivered = true;
      ch.mode = 'leave';
      return this.planLeave(ch, now);
    }
    const target = this.besideTile(parent, ch);
    const steps: Step[] = [];
    this.pushLeave(ch, steps);
    const held = ch.rng() < 0.5 ? 'papers' : 'box';
    const title = ch.info.title ?? tr('resultado');
    steps.push(
      { t: 'go', tx: target.x, ty: target.y, held },
      {
        t: 'do',
        fn: () => {
          ch.dir = facing(ch.x, ch.y, parent.x, parent.y);
          ch.showBubble('📦', tr('Entregando: {0}', [title]), 3000, this.now);
          ch.setIcon('box', 2800, this.now);
          parent.setIcon(parent.rng() < 0.5 ? 'heart' : 'check', 2800, this.now);
        },
      },
      { t: 'act', pose: 'talk', held, ms: 2700 },
      {
        t: 'do',
        fn: () => {
          ch.delivered = true;
          ch.mode = 'leave';
          this.social.delivered(ch, this.now);
        },
      },
    );
    ch.queue.push(...steps);
    return true;
  }

  /** Tile caminhável ao lado de alguém (evitando assentos e tiles ocupados), o mais próximo de quem vem. */
  private besideTile(target: Character, from: Character): { x: number; y: number } {
    const grid = this.building.grid;
    const busy = this.busyTiles(from.id, target.id);
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, 1],
      [0, -1],
      [-1, 1],
      [1, 1],
      [-1, -1],
      [1, -1],
    ] as const) {
      const x = target.tx + dx;
      const y = target.ty + dy;
      const cell = grid.get(x, y);
      if (cell === 0) continue;
      const d = Math.abs(x - from.tx) + Math.abs(y - from.ty) + (cell === SEAT ? 20 : 0) + (busy.has(y * grid.w + x) ? 40 : 0) + (dx && dy ? 3 : 0);
      if (d < bestD) {
        bestD = d;
        best = { x, y };
      }
    }
    return best ?? grid.nearestWalkable(target.tx, target.ty) ?? { x: target.tx, y: target.ty };
  }

  /** Tiles (índice y*w+x) onde há alguém parado ou indo parar, exceto `a` e `b`. */
  busyTiles(a: string, b?: string): Set<number> {
    const w = this.building.grid.w;
    const out = new Set<number>();
    for (const c of this.chars.values()) {
      if (c.gone || c.id === a || c.id === b) continue;
      out.add(c.ty * w + c.tx);
      const go = c.step?.t === 'go' ? c.step : c.queue.find((s): s is Extract<Step, { t: 'go' }> => s.t === 'go');
      if (go) out.add(go.ty * w + go.tx);
      if (c.standTile) out.add(c.standTile.y * w + c.standTile.x);
    }
    return out;
  }

  private randomFree(kinds: SpotKind[], ch: Character): SpotDef | null {
    const cands: SpotDef[] = [];
    for (const k of kinds) for (const s of this.spots.ofKind(k)) if (this.spots.isFree(s.id, ch.id)) cands.push(s);
    if (!cands.length) return null;
    return cands[Math.floor(ch.rng() * cands.length)];
  }

  private planOuting(ch: Character, now: number): boolean {
    const near = { tx: ch.tx, ty: ch.ty };
    const rng = ch.rng;
    const persona = personaOf(ch.info);
    // colegas à toa: a vontade é de companhia (a personalidade dosa) — TV, jogo, papo, aposta...
    if (this.social.hasCompany(ch, now) && rng() < 0.45 + persona.sociability * 0.4 && this.social.tryInitiate(ch, now, false)) return true;
    const avail: Partial<Record<IdleActivity, boolean>> = {
      coffee: !!this.spots.findFree('coffee', { by: ch.id }),
      water: !!this.spots.findFree('water', { by: ch.id }),
      bathroom: !!this.spots.findFree('stall', { by: ch.id }),
      lounge: LOUNGE_SEATS.some((k) => !!this.spots.findFree(k, { by: ch.id })),
      // jogos e conversas são rodas (social/): aqui só o que se faz sozinho
      pingpong: false,
      talk: false,
      window: !!this.spots.findFree('window', { by: ch.id }),
      shelf: !!this.spots.findFree('shelf', { by: ch.id }),
      arcade: !!this.spots.findFree('arcade', { by: ch.id }),
      snack: !!this.spots.findFree('snack', { by: ch.id }),
      stretch: true,
      mirror: !!this.social.plan('mirror', 1, ch),
      phone: !!this.randomFree(PHONE_SEATS, ch),
    };
    const what = pickIdleActivity(rng, avail, soloWeights(persona));
    if (!what) return false;
    const steps: Step[] = [];
    const goUse = (s: SpotDef, held: 'none' | 'coffee' = 'none'): void => {
      steps.push({ t: 'go', tx: s.tx, ty: s.ty, fx: s.x, fy: s.y, dir: s.dir, held });
    };
    const release = (s: SpotDef) => steps.push({ t: 'do', fn: () => this.spots.release(s.id, ch.id) });
    let carry: 'none' | 'coffee' | 'water' = 'none';

    switch (what) {
      case 'coffee': {
        const s = this.spots.findFree('coffee', { near, by: ch.id, rng })!;
        if (!this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        goUse(s);
        steps.push({ t: 'act', pose: 'use', ms: 1900, machine: s.furnitureId, icon: 'coffee' }, { t: 'act', pose: 'drink', held: 'coffee', ms: 2600 });
        release(s);
        carry = 'coffee';
        if (rng() < 0.45) {
          const seat = this.spots.findFree('cafe_seat', { by: ch.id, rng, near: { tx: s.tx, ty: s.ty } });
          if (seat && this.reserveTemp(ch, seat)) {
            steps.push(
              { t: 'go', tx: seat.tx, ty: seat.ty, held: 'coffee' },
              { t: 'enter', spot: seat.id },
              { t: 'act', pose: 'sit', held: 'coffee', ms: between(rng, 6000, 15000) },
              { t: 'exit' },
            );
            release(seat);
          }
        }
        break;
      }
      case 'water': {
        const s = this.spots.findFree('water', { near, by: ch.id, rng })!;
        if (!this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        goUse(s);
        steps.push({ t: 'act', pose: 'use', ms: 1000 }, { t: 'act', pose: 'drink', held: 'water', ms: 2500 });
        release(s);
        carry = rng() < 0.4 ? 'water' : 'none';
        break;
      }
      case 'bathroom': {
        const s = this.spots.findFree('stall', { by: ch.id, rng })!;
        if (!this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        steps.push({ t: 'go', tx: s.tx, ty: s.ty }, { t: 'stall', spot: s.id, ms: between(rng, 5000, 12000), phase: 0 });
        release(s);
        const sink = this.spots.findFree('sink', { near: { tx: s.tx, ty: s.ty }, by: ch.id });
        if (sink && this.reserveTemp(ch, sink)) {
          goUse(sink);
          steps.push({ t: 'act', pose: 'use', ms: 2200 });
          release(sink);
        }
        break;
      }
      case 'lounge': {
        const s = this.randomFree(LOUNGE_SEATS, ch);
        if (!s || !this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        steps.push({ t: 'go', tx: s.tx, ty: s.ty }, { t: 'enter', spot: s.id });
        if (rng() < (hasTrait(persona, 'sonecas') ? 0.7 : 0.25)) steps.push({ t: 'act', pose: 'sit', ms: between(rng, 3000, 6000) }, { t: 'act', pose: 'sleep', ms: between(rng, 8000, 16000), icon: 'zzz' });
        else steps.push({ t: 'act', pose: 'sit', ms: between(rng, 9000, 22000), icon: rng() < 0.3 ? 'music' : undefined });
        steps.push({ t: 'exit' });
        release(s);
        break;
      }
      case 'pingpong':
      case 'talk':
        return this.social.tryInitiate(ch, now, false);
      case 'mirror':
        return this.social.startSolo('mirror', ch, now);
      case 'phone': {
        // senta num puff/sofá/banco e fica rolando o celular
        const s = this.randomFree(PHONE_SEATS, ch);
        if (!s || !this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        steps.push({ t: 'go', tx: s.tx, ty: s.ty }, { t: 'enter', spot: s.id }, { t: 'act', pose: 'read', held: 'phone', ms: between(rng, 8000, 18000) }, { t: 'exit' });
        release(s);
        break;
      }
      case 'window': {
        // olhar pela janela ou dar uma conferida no quadro kanban da própria sala
        const board = rng() < 0.35 ? this.spots.findFree('whiteboard', { by: ch.id, filter: (p) => p.areaId === ch.roomId }) : null;
        const s = board ?? this.spots.findFree('window', { by: ch.id, rng });
        if (!s || !this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        goUse(s);
        steps.push({ t: 'act', pose: board ? 'read' : 'stand', held: board ? 'papers' : 'none', ms: between(rng, 5000, 10000), icon: rng() < 0.3 ? 'idea' : undefined });
        release(s);
        break;
      }
      case 'shelf': {
        const s = this.spots.findFree('shelf', { by: ch.id, rng })!;
        if (!this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        goUse(s);
        steps.push({ t: 'act', pose: 'read', held: 'book', ms: between(rng, 5000, 9000) });
        release(s);
        break;
      }
      case 'arcade': {
        const s = this.spots.findFree('arcade', { by: ch.id, rng })!;
        if (!this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        goUse(s);
        steps.push({ t: 'act', pose: 'use', ms: between(rng, 6000, 12000), icon: rng() < 0.4 ? 'star' : undefined });
        release(s);
        break;
      }
      case 'snack': {
        // máquina de snacks ou geladeira da copa
        const s = this.spots.findFree(rng() < 0.6 ? 'snack' : 'fridge', { by: ch.id, rng }) ?? this.spots.findFree('snack', { by: ch.id, rng });
        if (!s || !this.reserveTemp(ch, s)) return false;
        this.pushLeave(ch, steps);
        goUse(s);
        steps.push({ t: 'act', pose: 'use', ms: 1600 }, { t: 'act', pose: 'stand', ms: 900 });
        release(s);
        break;
      }
      case 'stretch': {
        const home = ch.homeSpot;
        if (!home) return false;
        steps.push({ t: 'exit' }, { t: 'act', pose: 'stretch', ms: 2600 }, { t: 'enter', spot: home });
        steps.push({ t: 'do', fn: () => (ch.nextOutingAt = this.now + idleSitMs(ch.rng, this.options().liveliness)) });
        ch.queue.push(...steps);
        return true;
      }
    }
    ch.queue.push(...steps);
    this.pushHome(ch, carry);
    void now;
    return true;
  }

  /** Volta para a mesa ao final de um passeio. */
  pushHome(ch: Character, held: 'none' | 'coffee' | 'water'): void {
    const home = this.spots.get(ch.homeSpot);
    ch.queue.push({ t: 'do', fn: () => this.releaseTemp(ch) });
    if (!home) return;
    ch.queue.push({ t: 'go', tx: home.tx, ty: home.ty, held }, { t: 'enter', spot: home.id });
    ch.queue.push({ t: 'do', fn: () => (ch.nextOutingAt = this.now + idleSitMs(ch.rng, this.options().liveliness)) });
  }

  /** Pose de descanso quando não há passos (na mesa: digitando, pedindo atenção, sentado ou cochilando). */
  private restPose(ch: Character, now: number): void {
    const spot = ch.atSpot ? this.spots.get(ch.atSpot) : undefined;
    const atHome = !!spot && ch.atSpot === ch.homeSpot;
    if (!spot) {
      // sem lugar (sala lotada): trabalha em pé com o notebook
      if (ch.mode === 'wait') ch.setPose('raise_hand');
      else if (ch.mode === 'work' && ch.standTile) ch.setPose('read', 'laptop');
      else ch.setPose('stand');
      return;
    }
    if (spot.kind === 'stand') {
      ch.dir = spot.dir;
      if (ch.mode === 'work') ch.setPose('read', 'laptop');
      else if (ch.mode === 'wait') ch.setPose('raise_hand');
      else ch.setPose('stand');
      return;
    }
    if (!spot.seated) {
      ch.setPose('stand');
      return;
    }
    ch.dir = spot.dir;
    // sem mesa (banqueta, poltrona, puff): trabalha no notebook
    const laptop = spot.kind === 'stool' || spot.kind === 'nook';
    if (atHome && ch.mode === 'work') ch.setPose('type', laptop ? 'laptop' : 'none');
    else if (atHome && ch.mode === 'wait') ch.setPose('raise_hand');
    else if (atHome && ch.mode === 'shell') this.shellPose(ch, spot, now);
    else if (ch.mode === 'idle' && this.longIdle(ch, now)) ch.setPose('sleep');
    else ch.setPose('sit');
  }

  /**
   * Pose da espera de shell sentado na mesa, pela escalada (sim/shell.ts): pipoca, braços cruzados
   * com giros na cadeira, bocejos sob a teia e, por fim, o cochilo. Sem alocação (roda por frame).
   */
  private shellPose(ch: Character, spot: SpotDef, now: number): void {
    // visita: de braços cruzados olhando o terminal, sempre (a escalada depende de um tempo que não veio do par)
    if (this.visit) {
      ch.setPose('wait');
      return;
    }
    const age = now - ch.shellSince;
    switch (ch.shellStage ?? shellStage(age)) {
      case 'popcorn':
        ch.setPose('wait', 'popcorn');
        return;
      case 'restless': {
        // giro completo na cadeira (direções em sequência rápida), de braços cruzados
        ch.dir = spinDir(spinPhase(age, ch.info.seed), spot.dir);
        ch.setPose('wait');
        return;
      }
      case 'cobweb': {
        const yawn = yawnPhase(age, ch.info.seed);
        if (yawn >= 0) {
          // bocejo: a cabeça pende e um 🥱 escapa
          if (now > ch.chatUntil) {
            ch.chatEmoji = '🥱';
            ch.chatUntil = now + 1300;
          }
          ch.setPose('sleep');
        } else ch.setPose('wait');
        return;
      }
      case 'nap':
        ch.setPose('sleep');
        return;
    }
  }

  // =================================================================== visita

  /** Ocioso há muito tempo (cochila na mesa, nem sempre aceita convite)? Na visita, nunca: o tempo não veio do par. */
  longIdle(ch: Character, now: number): boolean {
    return !this.visit && isLongIdle(ch.info.status, ch.info.statusSince, now);
  }

  /** Os personagens desenhados: os agentes e, na visita, o visitante (por último). */
  *people(): IterableIterator<Character> {
    yield* this.chars.values();
    if (this.manager && !this.manager.gone) yield this.manager;
    if (this.visitor && !this.visitor.gone) yield this.visitor;
    for (const g of this.guests.values()) if (!g.gone) yield g;
  }

  /** Um personagem desenhado pelo id (agente, o Gestor ou o visitante). */
  person(id: string): Character | undefined {
    return this.chars.get(id) ?? (this.manager?.id === id ? this.manager : this.visitor?.id === id ? this.visitor : this.guests.get(id));
  }

  /** Visita: o visitante surge no elevador da recepção e sai para o hall (null = tira o visitante). */
  setVisitor(info: AgentInfo | null, now: number): Character | null {
    const old = this.visitor;
    if (old) for (const e of this.elevators) e.release(old.id, now);
    this.visitor = null;
    this.visitorIntent = { ...NO_INTENT };
    if (!info) return null;
    let appearance;
    try {
      appearance = { ...this.art.appearanceFromSeed(info.seed, { look: info.look, sub: false, parts: info.parts }), lanyard: VISITOR_LANYARD };
    } catch {
      return null;
    }
    const ch = new Character(info, appearance);
    const el = this.elevators[0];
    const spot = el ? this.spots.get(el.spotId) : undefined;
    if (!el || !spot) return null;
    ch.placeAtTile(spot.tx, spot.ty);
    ch.x = spot.x;
    ch.y = spot.y - 6;
    ch.dir = 'down';
    ch.alpha = 0;
    ch.inside = true;
    ch.arriving = true;
    ch.hiddenUntil = el.reserveAppear(now);
    ch.queue.push({ t: 'elevOut', elev: el.index, phase: 0 });
    this.visitor = ch;
    return ch;
  }

  /** O visitante está no elevador (chegando ou saindo): não anda nem sai de novo. */
  get visitorBusy(): boolean {
    const v = this.visitor;
    if (!v || v.gone) return true;
    return v.leaving || [v.step, ...v.queue].some((s) => s?.t === 'elevOut' || s?.t === 'elevIn');
  }

  /** Visita: o visitante anda até o tile (clique; o teclado cancela). */
  visitorWalkTo(tx: number, ty: number, run = false): boolean {
    const v = this.visitor;
    if (!v || this.visitorBusy) return false;
    v.queue.length = 0;
    v.step = null;
    v.queue.push({ t: 'go', tx, ty, run });
    return true;
  }

  /** O elevador perto do visitante (a até EXIT_RADIUS tiles da frente), ou null: dali ele sai do prédio. */
  visitorElevator(): Elevator | null {
    const v = this.visitor;
    if (!v || this.visitorBusy) return null;
    const t = tileAt(v.x, v.y);
    for (const e of this.elevators) {
      const spot = this.spots.get(e.spotId);
      if (spot && Math.hypot(spot.tx - t.x, spot.ty - t.y) <= EXIT_RADIUS) return e;
    }
    return null;
  }

  /** Visita: o visitante entra no elevador mais perto e some; `done` quando a porta fecha (a cena manda o `leave`). */
  visitorExit(done: () => void): boolean {
    const v = this.visitor;
    if (!v || this.visitorBusy) return false;
    const t = tileAt(v.x, v.y);
    let best: { e: Elevator; d: number; tx: number; ty: number } | null = null;
    for (const e of this.elevators) {
      const spot = this.spots.get(e.spotId);
      if (!spot) continue;
      const d = Math.hypot(spot.tx - t.x, spot.ty - t.y);
      if (!best || d < best.d) best = { e, d, tx: spot.tx, ty: spot.ty };
    }
    if (!best) return false;
    v.queue.length = 0;
    v.step = null;
    v.leaving = true;
    this.visitorIntent = { ...NO_INTENT };
    v.queue.push({ t: 'go', tx: best.tx, ty: best.ty }, { t: 'elevIn', elev: best.e.index, phase: 0 }, { t: 'do', fn: done });
    return true;
  }

  /**
   * Luzes da visita (veja VisitLight): apagado, as salas sem ninguém escuras; discreto, as salas prontas acesas. Ao vivo,
   * nada (quem chega acende, o último a sair apaga). `instant`: sem a transição (a entrada no prédio).
   */
  applyVisitLight(now: number, instant = false): void {
    if (!this.visit || this.visitLight === 'live') return;
    const at = instant ? now - 10_000 : now;
    for (const room of this.rooms.values()) {
      if (!room.present || room.ghost) continue;
      if (this.visitLight === 'away') {
        if (room.lightOn && this.occupants(room) === 0 && !this.switchClaimValid(room)) room.setLight(false, at);
      } else if (!room.lightOn && room.phase === 'ready') room.setLight(true, at);
    }
  }

  /** Visita: o teclado anda livre (com colisão); senão, o passo da fila (elevador, caminho do clique). */
  private runVisitor(v: Character, dt: number, now: number): void {
    v.animT += dt * 1000;
    if (v.icon && now >= v.iconUntil) v.icon = null;
    const intent = this.visitorIntent;
    const busy = this.visitorBusy;
    if (!busy && (intent.dx || intent.dy)) {
      // o teclado manda: esquece o caminho do clique
      v.queue.length = 0;
      v.step = null;
      const r = stepFree(this.building.grid, { x: v.x, y: v.y, dir: v.dir }, intent, (intent.run ? RUN_SPEED : WALK_SPEED) * dt);
      v.x = r.x;
      v.y = r.y;
      v.dir = r.dir;
      const t = tileAt(v.x, v.y);
      v.tx = t.x;
      v.ty = t.y;
      v.setPose(r.moved ? (intent.run ? 'run' : 'walk') : 'stand');
      return;
    }
    if (!v.step) {
      v.step = v.queue.shift() ?? null;
      v.stepT = 0;
      v.stepStarted = false;
    }
    if (v.step) {
      const done = this.runStep(v, v.step, dt, now);
      v.stepT += dt * 1000;
      if (done) v.step = null;
      if (v.arriving && !v.step && !v.queue.length) v.arriving = false;
      return;
    }
    v.setPose('stand');
  }

  // =================================================================== o Gestor

  /** Sala do Gestor no prédio (a área de tipo 'manager'), se já existe. */
  private managerRoom(): RoomState | undefined {
    for (const r of this.rooms.values()) if (r.info.area?.type === 'manager' && !r.ghost && r.listed) return r;
    return undefined;
  }

  /** Cria, atualiza ou tira o Gestor pelo snapshot (meta.manager + a sala dele vinda do OfficeMapper). */
  private syncManager(snap: OfficeSnapshot, now: number, first: boolean): void {
    const meta = snap.meta.manager;
    const room = this.managerRoom();
    if (!meta || !room) {
      if (this.manager) this.removeManager();
      return;
    }
    const info = managerInfo(meta, snap.meta.identity?.name ?? '', room.id, now);
    const sig = lookSig(info);
    if (!this.manager || sig !== this.managerSig) {
      const old = this.manager;
      let appearance;
      try {
        appearance = this.art.appearanceFromSeed(info.seed, { look: info.look, sub: false, parts: info.parts });
      } catch {
        return;
      }
      const ch = new Character(info, appearance);
      ch.mode = 'work';
      if (old) {
        // aparência nova: troca o boneco no mesmo lugar, com o mesmo plano
        ch.x = old.x;
        ch.y = old.y;
        ch.tx = old.tx;
        ch.ty = old.ty;
        ch.dir = old.dir;
        ch.atSpot = old.atSpot;
        ch.seated = old.seated;
        ch.sortY = old.sortY;
        ch.homeSpot = old.homeSpot;
        ch.tempSpots = old.tempSpots;
        ch.step = old.step;
        ch.stepT = old.stepT;
        ch.stepStarted = old.stepStarted;
        ch.queue.push(...old.queue);
      } else {
        const desk = this.managerDesk(room);
        if (desk && this.spots.reserve(desk.id, MANAGER_ID)) {
          ch.homeSpot = desk.id;
          ch.placeAtTile(desk.tx, desk.ty);
          this.snapTo(ch, desk);
          ch.setPose('type');
        } else {
          const door = room.layout.door;
          if (door) ch.placeAtTile(door.x, door.y);
        }
      }
      this.manager = ch;
      this.managerSig = sig;
      if (!this.managerNextAt) this.managerNextAt = now + managerBreakMs(ch.rng) * (first ? 0.5 : 1);
    } else {
      this.manager.info = { ...this.manager.info, name: info.name, roomId: room.id };
    }
    this.syncManagerMail(meta);
  }

  private removeManager(): void {
    if (!this.manager) return;
    this.spots.releaseAll(MANAGER_ID);
    this.manager = null;
    this.managerSig = '';
    this.managerOutbox.length = 0;
  }

  /** A mesa do Gestor: a primeira mesa da sala dele. */
  private managerDesk(room: RoomState): SpotDef | undefined {
    return room.layout.spots.find((s) => s.kind === 'desk');
  }

  /** E-mails novos ou recém-entregues entram na fila do Gestor (os de antes de abrir a página, não). */
  private syncManagerMail(meta: ManagerMeta): void {
    const prime = this.managerSeq < 0;
    if (!prime && meta.mail.seq === this.managerSeq) return;
    this.managerSeq = meta.mail.seq;
    for (const b of meta.mail.recent) {
      const before = this.managerSeen.get(b.id);
      this.managerSeen.set(b.id, b.state);
      if (prime) continue;
      // novo (entregue ou pendente) ou pendente que acabou de ser entregue a alguém
      // o agente avisou que concluiu: o envelope volta ao Gestor e ele vai apresentar
      if (b.source === 'done') {
        if (before === undefined) this.onDoneMail(b);
        continue;
      }
      const fresh = before === undefined && (b.state === 'delivered' || b.state === 'pending');
      const claimed = before === 'pending' && b.state === 'delivered';
      if ((fresh || claimed) && !this.managerOutbox.some((o) => o.id === b.id)) this.managerOutbox.push(b);
    }
    if (this.managerSeen.size > 200) {
      const keep = new Set(meta.mail.recent.map((b) => b.id));
      for (const id of [...this.managerSeen.keys()]) if (!keep.has(id)) this.managerSeen.delete(id);
    }
    if (this.managerOutbox.length > 6) this.managerOutbox.splice(0, this.managerOutbox.length - 6);
  }

  private runManager(m: Character, dt: number, now: number): void {
    m.animT += dt * 1000;
    m.updateLane(dt);
    if (m.icon && now >= m.iconUntil) m.icon = null;
    if (!m.step) {
      m.step = m.queue.shift() ?? null;
      m.stepT = 0;
      m.stepStarted = false;
    }
    if (m.step) {
      const done = this.runStep(m, m.step, dt, now);
      m.stepT += dt * 1000;
      if (done) m.step = null;
      return;
    }
    if (now >= m.thinkAt && !this.thinkManager(m, now)) m.thinkAt = now + 500;
    if (!m.step && !m.queue.length) this.restPose(m, now);
  }

  /** Próximo plano do Gestor: mandar e-mail, voltar para a mesa ou sair para café, lanche, supervisão ou reunião. */
  private thinkManager(m: Character, now: number): boolean {
    const room = this.managerRoom();
    if (!room || !room.present) return false;
    if (!m.homeSpot || !this.spots.get(m.homeSpot)) {
      const desk = this.managerDesk(room);
      if (desk && this.spots.reserve(desk.id, MANAGER_ID)) m.homeSpot = desk.id;
    }
    const mail = this.managerOutbox.shift();
    if (mail) return this.planManagerMail(m, mail);
    const home = this.spots.get(m.homeSpot);
    if (home && m.atSpot !== home.id) {
      const steps: Step[] = [];
      this.pushLeave(m, steps);
      steps.push({ t: 'go', tx: home.tx, ty: home.ty }, { t: 'enter', spot: home.id });
      m.queue.push(...steps);
      return true;
    }
    if (now < this.managerNextAt) return false;
    this.managerNextAt = now + managerBreakMs(m.rng);
    return this.planManagerBreak(m);
  }

  /** Digita o e-mail e o envelope voa até quem recebe (ou até o quadro da sala do setor, se ainda está pendente). */
  private planManagerMail(m: Character, mail: MailBrief): boolean {
    const seated = !!m.atSpot && m.atSpot === m.homeSpot;
    m.queue.push(
      seated ? { t: 'act', pose: 'type', ms: MANAGER_TYPE_MS, icon: 'chat' } : { t: 'act', pose: 'read', held: 'phone', ms: MANAGER_TYPE_MS },
      {
        t: 'do',
        fn: () => {
          const to = mail.to ? this.chars.get(mail.to) : undefined;
          if (to && !to.gone && !to.leaving) {
            this.pushEffect({ kind: 'envelope', charId: MANAGER_ID, toId: to.id, at: this.now });
            to.showBubble('✉️', tr('E-mail do Gestor'), 3500, this.now);
            return;
          }
          const board = this.sectorBoard(mail.sector);
          if (board) this.pushEffect({ kind: 'envelope', charId: MANAGER_ID, to: { x: board.x, y: board.y - 20 }, at: this.now });
          m.showBubble('✉️', tr('Demanda enviada'), 2500, this.now);
        },
      },
    );
    return true;
  }

  /** Quadro da sala de um setor (a primeira área desse tipo; sem sala do setor, o da primeira sala). */
  private sectorBoard(sector: MailBrief['sector']): SpotDef | undefined {
    let fallback: SpotDef | undefined;
    for (const r of this.rooms.values()) {
      const type = r.info.area?.type;
      if (!r.present || r.ghost || type === 'manager' || type === 'meeting') continue;
      const board = r.layout.spots.find((s) => s.kind === 'whiteboard');
      if (!board) continue;
      if (type === sector) return board;
      fallback ??= board;
    }
    return fallback;
  }

  /** Uma saída da mesa: café, lanche, supervisionar alguém trabalhando, reunião numa sala com gente ou uma volta. */
  private planManagerBreak(m: Character): boolean {
    const rng = m.rng;
    const busy = [...this.chars.values()].filter((c) => !c.gone && !c.leaving && !c.inside && c.mode === 'work' && c.atSpot);
    const byRoom = new Map<string, Character[]>();
    for (const c of this.chars.values()) {
      if (c.gone || c.leaving || !c.atSpot) continue;
      const l = byRoom.get(c.roomId) ?? [];
      l.push(c);
      byRoom.set(c.roomId, l);
    }
    const freeBoard = (roomId: string) => this.rooms.get(roomId)?.layout.spots.find((s) => s.kind === 'whiteboard' && this.spots.isFree(s.id));
    const meetRooms = [...byRoom.entries()].filter(([id, l]) => l.length >= 2 && !!freeBoard(id));
    const what = pickManagerActivity(rng, {
      coffee: !!this.spots.findFree('coffee', { by: MANAGER_ID }),
      snack: !!(this.spots.findFree('snack', { by: MANAGER_ID }) ?? this.spots.findFree('fridge', { by: MANAGER_ID })),
      supervise: busy.length > 0,
      motivate: this.longWorkers(this.now).length > 0,
      meeting: meetRooms.length > 0,
      stroll: !!(this.spots.findFree('window', { by: MANAGER_ID }) ?? this.spots.findFree('water', { by: MANAGER_ID })),
    });
    if (!what) return false;
    const steps: Step[] = [];
    this.pushLeave(m, steps);
    const release = (sp: SpotDef) => steps.push({ t: 'do', fn: () => this.spots.release(sp.id, MANAGER_ID) });
    switch (what) {
      case 'coffee': {
        const sp = this.spots.findFree('coffee', { near: { tx: m.tx, ty: m.ty }, by: MANAGER_ID, rng });
        if (!sp || !this.reserveTemp(m, sp)) return false;
        steps.push(
          { t: 'go', tx: sp.tx, ty: sp.ty, fx: sp.x, fy: sp.y, dir: sp.dir },
          { t: 'act', pose: 'use', ms: 1900, machine: sp.furnitureId, icon: 'coffee' },
          { t: 'act', pose: 'drink', held: 'coffee', ms: 2600 },
        );
        release(sp);
        break;
      }
      case 'snack': {
        const sp = this.spots.findFree(rng() < 0.6 ? 'snack' : 'fridge', { by: MANAGER_ID, rng }) ?? this.spots.findFree('snack', { by: MANAGER_ID, rng });
        if (!sp || !this.reserveTemp(m, sp)) return false;
        steps.push({ t: 'go', tx: sp.tx, ty: sp.ty, fx: sp.x, fy: sp.y, dir: sp.dir }, { t: 'act', pose: 'use', ms: 1600 }, { t: 'act', pose: 'stand', ms: 900 });
        release(sp);
        break;
      }
      case 'supervise': {
        const target = busy[Math.floor(rng() * busy.length) % busy.length];
        const at = this.besideTile(target, m);
        steps.push(
          { t: 'go', tx: at.x, ty: at.y, held: 'papers' },
          {
            t: 'do',
            fn: () => {
              m.dir = facing(m.x, m.y, target.x, target.y);
              m.showBubble('👀', tr('Supervisionando {0}', [target.info.name]), 3500, this.now);
              if (!target.gone && target.chatUntil < this.now) {
                target.chatEmoji = rng() < 0.5 ? '👍' : '🙂';
                target.chatUntil = this.now + 2500;
              }
            },
          },
          { t: 'act', pose: 'read', held: 'papers', ms: 4000 },
        );
        break;
      }
      case 'motivate': {
        const list = this.longWorkers(this.now);
        const target = list[Math.floor(rng() * list.length) % list.length];
        if (!target) return false;
        this.motivatedAt.set(target.id, this.now);
        const at = this.besideTile(target, m);
        steps.push(
          { t: 'go', tx: at.x, ty: at.y },
          {
            t: 'do',
            fn: () => {
              m.dir = facing(m.x, m.y, target.x, target.y);
              m.showBubble('💪', pickLine(MOTIVATE_LINES, rng), 3800, this.now);
              if (!target.gone) {
                target.chatEmoji = rng() < 0.5 ? '😄' : '💪';
                target.chatUntil = this.now + 3000;
              }
            },
          },
          { t: 'act', pose: 'talk', ms: 3800 },
        );
        break;
      }
      case 'meeting': {
        const [roomId, people] = meetRooms[Math.floor(rng() * meetRooms.length) % meetRooms.length];
        const board = freeBoard(roomId);
        if (!board || !this.reserveTemp(m, board)) return false;
        steps.push(
          { t: 'go', tx: board.tx, ty: board.ty, fx: board.x, fy: board.y, dir: board.dir },
          {
            t: 'do',
            fn: () => {
              m.dir = 'down';
              m.showBubble('📊', tr('Reunião rápida'), 4000, this.now);
              for (const c of people) {
                if (c.gone || c.leaving || c.chatUntil > this.now) continue;
                c.chatEmoji = '💬';
                c.chatUntil = this.now + 3000;
              }
            },
          },
          { t: 'act', pose: 'talk', ms: 6000, dir: 'down' },
        );
        release(board);
        break;
      }
      case 'stroll': {
        const sp = this.spots.findFree('window', { by: MANAGER_ID, rng }) ?? this.spots.findFree('water', { by: MANAGER_ID, rng });
        if (!sp || !this.reserveTemp(m, sp)) return false;
        steps.push({ t: 'go', tx: sp.tx, ty: sp.ty, fx: sp.x, fy: sp.y, dir: sp.dir }, { t: 'act', pose: 'stand', ms: 5000, icon: rng() < 0.4 ? 'idea' : undefined });
        release(sp);
        break;
      }
    }
    steps.push({ t: 'do', fn: () => this.releaseTemp(m) });
    m.queue.push(...steps);
    return true;
  }

  // =================================================================== visitantes (colegas da rede)

  /** Os colegas que estão visitando: quem chega sai do elevador; quem foi embora volta para ele. */
  private syncGuests(list: readonly GuestInfo[] | undefined, now: number): void {
    const want = new Map((list ?? []).map((g) => [g.id, g]));
    for (const [id, ch] of this.guests) {
      const g = want.get(id);
      if (!g) {
        if (!ch.leaving) this.guestLeave(ch);
        continue;
      }
      const roomId = g.roomId && this.rooms.has(g.roomId) ? g.roomId : ch.info.roomId;
      if (roomId !== ch.info.roomId) ch.thinkAt = now;
      ch.info = { ...ch.info, name: g.name, roomId };
    }
    for (const g of want.values()) {
      if (this.guests.has(g.id)) continue;
      const info = guestInfo(g, now);
      if (g.roomId && this.rooms.has(g.roomId)) info.roomId = g.roomId;
      let appearance;
      try {
        appearance = { ...this.art.appearanceFromSeed(info.seed, { look: info.look, sub: false, parts: info.parts }), lanyard: VISITOR_LANYARD };
      } catch {
        continue;
      }
      const el = this.elevators[0];
      const spot = el ? this.spots.get(el.spotId) : undefined;
      if (!el || !spot) continue;
      const ch = new Character(info, appearance);
      ch.placeAtTile(spot.tx, spot.ty);
      ch.x = spot.x;
      ch.y = spot.y - 6;
      ch.dir = 'down';
      ch.alpha = 0;
      ch.inside = true;
      ch.arriving = true;
      ch.hiddenUntil = el.reserveAppear(now);
      ch.queue.push({ t: 'elevOut', elev: el.index, phase: 0 }, { t: 'do', fn: () => ch.showBubble('👋', tr('Oi! Vim conhecer o escritório'), 3200, this.now) });
      ch.thinkAt = now + 1500;
      this.guests.set(g.id, ch);
    }
  }

  private guestLeave(ch: Character): void {
    ch.leaving = true;
    ch.queue.length = 0;
    ch.step = null;
    const el = this.pickElevator(ch);
    const es = this.spots.get(el.spotId);
    if (!es) {
      ch.gone = true;
      return;
    }
    ch.queue.push(
      { t: 'do', fn: () => ch.showBubble('👋', tr('Valeu pela visita!'), 2600, this.now) },
      { t: 'go', tx: es.tx, ty: es.ty, fx: es.tx * TILE + FOOT_DX + (es.x - (es.tx * TILE + FOOT_DX)) * 0.5, fy: es.ty * TILE + FOOT_DY - 2, dir: 'up' },
      { t: 'elevIn', elev: el.index, phase: 0 },
      { t: 'remove' },
    );
  }

  private runGuest(g: Character, dt: number, now: number): void {
    g.animT += dt * 1000;
    g.updateLane(dt);
    if (g.icon && now >= g.iconUntil) g.icon = null;
    if (!g.step) {
      g.step = g.queue.shift() ?? null;
      g.stepT = 0;
      g.stepStarted = false;
    }
    if (g.step) {
      const done = this.runStep(g, g.step, dt, now);
      g.stepT += dt * 1000;
      if (done) g.step = null;
      return;
    }
    if (g.leaving || now < g.thinkAt) {
      if (!g.step && !g.queue.length) this.restPose(g, now);
      return;
    }
    g.arriving = false;
    g.thinkAt = now + 2_000;
    this.planGuestWalk(g);
  }

  /** Conhecendo o escritório: vai a um ponto em pé da sala onde o colega está (ou de outra sala), olha e comenta. */
  private planGuestWalk(g: Character): void {
    const rooms = [...this.rooms.values()].filter((r) => r.present && !r.ghost && r.listed);
    const room = this.rooms.get(g.info.roomId) ?? rooms[Math.floor(g.rng() * rooms.length) % Math.max(1, rooms.length)];
    if (!room) return;
    const spots = room.layout.spots.filter((s) => !s.seated && s.kind !== 'elevator');
    const sp = spots[Math.floor(g.rng() * spots.length) % Math.max(1, spots.length)];
    if (!sp) return;
    const look = 2_500 + g.rng() * 4_000;
    g.queue.push({ t: 'go', tx: sp.tx, ty: sp.ty }, { t: 'until', cond: () => false, minMs: look, maxMs: look, dir: sp.dir });
    if (g.rng() < 0.35) g.queue.push({ t: 'do', fn: () => g.showBubble('👀', GUEST_LINES[Math.floor(g.rng() * GUEST_LINES.length) % GUEST_LINES.length], 3000, this.now) });
    // quem está perto acena para o visitante
    const near = [...this.chars.values()].find((c) => c.roomId === room.id && !c.leaving && !c.gone && c.chatUntil < this.now && Math.abs(c.tx - sp.tx) + Math.abs(c.ty - sp.ty) <= 4);
    if (near && g.rng() < 0.5) {
      near.chatEmoji = '👋';
      near.chatUntil = this.now + 2_500;
    }
  }

  // =================================================================== comemorações, reuniões e motivação

  /** Sala de reuniões chique (a área fixa 'meeting'), se já está no prédio. */
  private meetingRoom(): RoomState | undefined {
    for (const r of this.rooms.values()) if (r.info.area?.type === 'meeting' && !r.ghost && r.listed && r.present) return r;
    return undefined;
  }

  /** Pode ser chamado para um evento agora (não está saindo, esperando você nem entregando). */
  private available(ch: Character | null | undefined): ch is Character {
    return !!ch && !ch.gone && !ch.leaving && !ch.inside && !ch.arriving && ch.mode !== 'wait' && ch.mode !== 'leave' && ch.mode !== 'deliver' && !ch.gathering;
  }

  /** Fim de turno de um principal: projeto longo vira comemoração com o sino da sala. */
  private onMainDone(ch: Character, act: { durationMs?: number }, now: number): void {
    if (!this.visit && (act.durationMs ?? 0) >= CELEBRATE_MS) this.planBell(ch, now);
  }

  /**
   * Comemoração de projeto longo: quem terminou vai até o sino da sala e toca; a sala inteira levanta e pula (a festa
   * de sala, com confete) e depois todo mundo pega refrigerante, salgado ou suco.
   */
  private planBell(ch: Character, now: number): void {
    const room = this.rooms.get(ch.roomId);
    if (!room || !room.present || !this.available(ch)) return;
    const bell = room.layout.spots.find((s) => s.kind === 'bell') ?? room.layout.spots.find((s) => s.kind === 'whiteboard');
    this.interrupt(ch);
    const steps: Step[] = [];
    this.pushLeave(ch, steps);
    if (bell) steps.push({ t: 'go', tx: bell.tx, ty: bell.ty, fx: bell.x, fy: bell.y, dir: bell.dir, run: true });
    steps.push(
      {
        t: 'do',
        fn: () => {
          ch.showBubble('🔔', pickLine(CELEBRATE_LINES, ch.rng), 3500, this.now);
          this.roomFx.active.set(room.id, {
            roomId: room.id,
            kind: 'party',
            text: tr('🔔 Projeto concluído!'),
            agentId: ch.id,
            key: this.now,
            start: this.now,
            end: this.now + 12_000,
            cheered: new Set(),
            sticky: true,
          });
          this.partyFood.push({ roomId: room.id, at: this.now + 4_200 });
        },
      },
      { t: 'act', pose: 'use', ms: 1400, dir: bell?.dir ?? 'up' },
      { t: 'act', pose: 'cheer', ms: 2600 },
    );
    ch.queue.push(...steps);
    void now;
  }

  /** Depois dos pulinhos: cada um pega uma bebida ou um salgado da festa. */
  private servePartyFood(now: number): void {
    for (let i = this.partyFood.length - 1; i >= 0; i--) {
      const p = this.partyFood[i];
      if (now < p.at) continue;
      this.partyFood.splice(i, 1);
      for (const c of this.chars.values()) {
        if (c.roomId !== p.roomId || !this.available(c) || c.queue.length || c.step) continue;
        const food = PARTY_FOOD[Math.floor(c.rng() * PARTY_FOOD.length) % PARTY_FOOD.length];
        const home = this.spots.get(c.homeSpot);
        if (home && c.atSpot === home.id && home.seated) c.queue.push({ t: 'exit' });
        c.queue.push({ t: 'act', pose: food.pose, held: food.held, ms: 2800 });
        if (home && c.atSpot === home.id && home.seated) c.queue.push({ t: 'enter', spot: home.id });
        c.chatEmoji = food.emoji;
        c.chatUntil = now + 3_000;
        if (c.rng() < 0.35) c.showBubble(food.emoji, pickLine(PARTY_LINES, c.rng), 2600, now);
      }
    }
  }

  /** Leva alguém a um lugar da sala de reuniões (poltrona ou o quadro), fica lá e volta. */
  private meetingSteps(ch: Character, spot: SpotDef, ms: number, pose: 'talk' | 'read' | 'sit', onArrive?: () => void): Step[] {
    const steps: Step[] = [];
    this.pushLeave(ch, steps);
    steps.push({ t: 'go', tx: spot.tx, ty: spot.ty, fx: spot.x, fy: spot.y, dir: spot.dir });
    if (spot.seated) steps.push({ t: 'enter', spot: spot.id });
    if (onArrive) steps.push({ t: 'do', fn: onArrive });
    if (pose === 'sit') steps.push({ t: 'until', cond: () => false, minMs: ms, maxMs: ms, dir: spot.dir });
    else steps.push({ t: 'act', pose, ms, dir: spot.dir, seated: !!spot.seated });
    if (spot.seated) steps.push({ t: 'exit' });
    steps.push({ t: 'do', fn: () => this.releaseTemp(ch) });
    return steps;
  }

  /** Lugares livres para sentar na sala de reuniões. */
  private meetingSeats(room: RoomState): SpotDef[] {
    return room.layout.spots.filter((s) => (s.kind === 'nook' || s.kind === 'stool') && this.spots.isFree(s.id));
  }

  /**
   * Discussão de ideias: um principal com dois ou mais subagentes leva a equipe à sala de reuniões (no máximo uma vez a
   * cada 15 min por principal).
   */
  private checkMeetings(now: number): void {
    if (now < this.nextMeetingCheck) return;
    this.nextMeetingCheck = now + 5_000;
    const room = this.meetingRoom();
    if (!room || this.visit) return;
    for (const main of this.chars.values()) {
      if (main.info.kind !== 'main' || !this.available(main) || main.mode !== 'work') continue;
      if ((this.lastMeeting.get(main.id) ?? 0) > now - MEETING_EVERY_MS) continue;
      const subs = [...this.chars.values()].filter((c) => c.info.parentId === main.id && this.available(c));
      if (subs.length < 2) continue;
      const seats = this.meetingSeats(room);
      if (seats.length < 3) return;
      this.lastMeeting.set(main.id, now);
      const crew = [main, ...subs.slice(0, Math.min(4, seats.length - 1))];
      crew.forEach((c, i) => {
        const seat = seats[i];
        if (!this.reserveTemp(c, seat)) return;
        this.interrupt(c);
        c.queue.push(
          ...this.meetingSteps(c, seat, MEETING_MS, 'talk', () => {
            if (c === main) c.showBubble('💡', pickLine(MEETING_LINES, c.rng), 4000, this.now);
            else {
              c.chatEmoji = c.rng() < 0.5 ? '💡' : '💬';
              c.chatUntil = this.now + 3_500;
            }
          }),
        );
      });
      return;
    }
  }

  /** Demanda concluída: o envelope volta para o Gestor e quem fez vai apresentar na sala de reuniões. */
  private onDoneMail(b: MailBrief): void {
    const ch = b.to ? this.chars.get(b.to) : undefined;
    if (!ch || ch.gone) return;
    if (this.manager && !this.manager.gone) this.pushEffect({ kind: 'envelope', charId: ch.id, toId: MANAGER_ID, at: this.now });
    ch.showBubble('📨', tr('Demanda concluída!'), 3000, this.now);
    // projeto longo já comemora com o sino; os outros apresentam
    if ((b.minutes ?? 0) * 60_000 >= CELEBRATE_MS) return;
    this.planPresentation(ch);
  }

  /** Apresentação: quem concluiu fica no quadro da sala de reuniões; o Gestor e quem está à toa no projeto assistem. */
  private planPresentation(ch: Character): void {
    const room = this.meetingRoom();
    if (!room || !this.available(ch)) return;
    const board = room.layout.spots.find((s) => s.kind === 'whiteboard' && this.spots.isFree(s.id));
    if (!board || !this.reserveTemp(ch, board)) return;
    this.interrupt(ch);
    ch.queue.push(
      ...this.meetingSteps(ch, board, PRESENT_MS, 'talk', () => {
        ch.dir = 'down';
        ch.showBubble('📊', pickLine(PRESENT_LINES, ch.rng), 4500, this.now);
      }),
    );
    const seats = this.meetingSeats(room);
    const audience: Character[] = [];
    const m = this.manager;
    if (m && !m.gone && !m.step && !m.queue.length) audience.push(m);
    for (const c of this.chars.values()) {
      if (audience.length >= 4) break;
      if (c !== ch && c.roomId === ch.roomId && c.mode === 'idle' && this.available(c) && !c.queue.length) audience.push(c);
    }
    audience.forEach((c, i) => {
      const seat = seats[i];
      if (!seat) return;
      const ok = c === m ? this.spots.reserve(seat.id, MANAGER_ID) : this.reserveTemp(c, seat);
      if (!ok) return;
      if (c === m) {
        c.queue.push(
          ...this.meetingSteps(c, seat, PRESENT_MS, 'sit', () => c.showBubble('👏', tr('Ótimo trabalho!'), 2500, this.now + 4000)),
          { t: 'do', fn: () => this.spots.release(seat.id, MANAGER_ID) },
        );
      } else {
        this.interrupt(c);
        c.queue.push(...this.meetingSteps(c, seat, PRESENT_MS, 'sit'));
      }
    });
  }

  /** Quem está trabalhando sem parar há muito tempo (o Gestor passa para motivar; uma vez a cada 30 min por pessoa). */
  private longWorkers(now: number): Character[] {
    return [...this.chars.values()].filter(
      (c) => !c.gone && !c.leaving && c.mode === 'work' && !!c.atSpot && c.info.status === 'working' && now - c.info.statusSince >= MOTIVATE_MS && (this.motivatedAt.get(c.id) ?? 0) < now - 30 * 60_000,
    );
  }

  /** Vida do dia a dia (a cada segundo): reclamação de quem está de mau humor, cumprimentos e papo de trabalho. */
  private ambient(now: number): void {
    if (now < this.nextAmbientAt || this.visit) return;
    this.nextAmbientAt = now + 1_000;
    const people = [...this.chars.values()].filter((c) => this.available(c) && !!c.atSpot && c.chatUntil < now && !c.step && !c.queue.length);
    for (const c of people) {
      const mood = c.info.mood;
      if (mood === undefined || mood >= MOOD.bad) continue;
      const next = this.nextComplainAt.get(c.id) ?? now + this.span(COMPLAIN_MS, c.rng) * (mood < MOOD.stressed ? 1 : 2);
      if (!this.nextComplainAt.has(c.id)) this.nextComplainAt.set(c.id, next);
      if (now < next) continue;
      this.nextComplainAt.set(c.id, now + this.span(COMPLAIN_MS, c.rng) * (mood < MOOD.stressed ? 1 : 2));
      c.showBubble(mood < MOOD.stressed ? '😫' : '😒', pickLine(COMPLAINT_LINES, c.rng), 3200, now);
      const home = this.spots.get(c.homeSpot);
      if (mood < MOOD.stressed && home && c.atSpot === home.id && c.mode === 'idle') c.queue.push({ t: 'act', pose: 'sulk', ms: 2400, seated: !!home.seated });
    }
    // papo de trabalho entre dois colegas da mesma sala
    if (people.length < 2) return;
    const a = people[Math.floor(Math.random() * people.length) % people.length];
    if ((this.nextChatAt.get(a.id) ?? 0) > now) return;
    const mates = people.filter((b) => b !== a && b.roomId === a.roomId && Math.abs(b.tx - a.tx) + Math.abs(b.ty - a.ty) <= 6);
    this.nextChatAt.set(a.id, now + this.span(CHAT_MS, a.rng));
    if (!mates.length || a.rng() > 0.5) return;
    const b = mates[Math.floor(a.rng() * mates.length) % mates.length];
    this.nextChatAt.set(b.id, now + this.span(CHAT_MS, b.rng));
    a.showBubble('💬', pickLine(WORK_TALK, a.rng), 3200, now);
    b.chatEmoji = b.rng() < 0.5 ? '😂' : '👍';
    b.chatUntil = now + 2_800;
  }

  /** Recém-chegado cumprimenta quem já está na sala. */
  private greet(ch: Character, now: number): void {
    if (this.visit) return;
    const others = [...this.chars.values()].filter((c) => c !== ch && c.roomId === ch.roomId && this.available(c) && !!c.atSpot);
    if (!others.length || ch.rng() > 0.6) return;
    ch.showBubble('👋', pickLine(GREETING_LINES, ch.rng), 2800, now);
    const o = others[Math.floor(ch.rng() * others.length) % others.length];
    if (o.chatUntil < now) {
      o.chatEmoji = '👋';
      o.chatUntil = now + 2_400;
    }
  }

  /** Frase de efeito: frustração a cada erro (às vezes) e vitória quando o que dava errado passa. */
  private reactStruggle(ch: Character, failed: boolean, now: number): void {
    if (this.visit || ch.leaving) return;
    const streak = this.errStreak.get(ch.id) ?? 0;
    if (failed) {
      this.errStreak.set(ch.id, streak + 1);
      if (ch.rng() < 0.25 + Math.min(streak, 3) * 0.2) ch.showBubble('😤', pickLine(FRUSTRATION_LINES, ch.rng), 3000, now);
      return;
    }
    if (streak >= STRUGGLE_ERRORS) {
      ch.showBubble('🎉', pickLine(VICTORY_LINES, ch.rng), 3200, now);
      ch.setIcon('star', 2600, now);
      this.pushEffect({ kind: 'confetti', charId: ch.id, at: now });
    }
    if (streak) this.errStreak.delete(ch.id);
  }

  private span(r: readonly [number, number], rng: () => number): number {
    return r[0] + rng() * (r[1] - r[0]);
  }

  // =================================================================== aba oculta

  /** Avança tudo instantaneamente para os destinos (usado ao voltar de uma aba oculta). */
  fastForward(now: number): void {
    this.now = now;
    for (const room of this.rooms.values()) {
      if (room.phase === 'building') room.setPhase('ready', now - 10_000);
      if (room.phase === 'dismantling') room.setPhase('gone', now);
      room.lightAt = now - 10_000;
    }
    this.updateRooms(now);
    for (const e of this.elevators) e.reset();
    this.machineUntil.clear();
    this.social.reset(now);
    for (const ch of [...this.chars.values()]) {
      for (let guard = 0; guard < 60 && !ch.gone; guard++) {
        if (!ch.step) ch.step = ch.queue.shift() ?? null;
        if (!ch.step) break;
        this.finishStep(ch, ch.step, now);
        ch.step = null;
      }
      ch.gathering = null;
      if (ch.leaving && !ch.gone) ch.gone = true;
      if (ch.gone) {
        this.spots.releaseAll(ch.id);
        this.chars.delete(ch.id);
        continue;
      }
      ch.alpha = 1;
      ch.inside = false;
      ch.arriving = false;
      ch.hiddenUntil = 0;
      ch.stepT = 0;
      if (ch.mode === 'work' || ch.mode === 'wait' || ch.mode === 'idle' || ch.mode === 'shell') {
        ch.reactUntil = 0;
        this.assignHome(ch);
        const home = this.spots.get(ch.homeSpot);
        if (home) {
          this.snapTo(ch, home);
          ch.standTile = null;
        } else {
          ch.atSpot = null;
          ch.seated = false;
          ch.sortY = null;
          this.placeOverflow(ch);
        }
        this.releaseTemp(ch);
        ch.nextOutingAt = now + idleSitMs(ch.rng, this.options().liveliness);
      }
    }
    for (const room of this.rooms.values()) {
      if (room.present && this.occupants(room) > 0) room.setLight(true, now - 10_000);
      room.switchClaim = null;
    }
    this.stallBusy.clear();
    // o visitante termina o que fazia: chega ao hall ou, saindo, entra no elevador (e a saída acontece)
    const v = this.visitor;
    if (v) {
      for (let guard = 0; guard < 10; guard++) {
        if (!v.step) v.step = v.queue.shift() ?? null;
        if (!v.step) break;
        const s = v.step;
        v.step = null;
        if (s.t === 'elevIn') {
          v.inside = true;
          v.alpha = 0;
        } else this.finishStep(v, s, now);
      }
      if (!v.leaving) {
        v.alpha = 1;
        v.inside = false;
        v.arriving = false;
        v.hiddenUntil = 0;
        v.setPose('stand');
      }
    }
    if (this.visit) this.applyVisitLight(now);
  }

  private finishStep(ch: Character, s: Step, now: number): void {
    switch (s.t) {
      case 'go':
        ch.placeAtTile(s.tx, s.ty);
        if (s.fx !== undefined && s.fy !== undefined) {
          ch.x = s.fx;
          ch.y = s.fy;
        }
        if (s.dir) ch.dir = s.dir;
        break;
      case 'enter': {
        const spot = this.spots.get(s.spot);
        if (spot) this.snapTo(ch, spot);
        break;
      }
      case 'exit':
        if (ch.atSpot) {
          const spot = this.spots.get(ch.atSpot);
          if (spot) ch.placeAtTile(spot.tx, spot.ty);
        }
        ch.atSpot = null;
        ch.seated = false;
        ch.sortY = null;
        break;
      case 'switch': {
        const room = this.rooms.get(s.room);
        if (room && (!s.onlyIfLast || isLastInRoom(room.id, ch.id, this.chars.values()))) room.setLight(s.on, now - 10_000);
        break;
      }
      case 'stall': {
        const spot = this.spots.get(s.spot);
        if (spot) ch.placeAtTile(spot.tx, spot.ty);
        break;
      }
      case 'elevOut': {
        const el = this.elevators[s.elev] ?? this.elevators[0];
        const spot = this.spots.get(el.spotId);
        if (spot) ch.placeAtTile(spot.tx, spot.ty);
        break;
      }
      case 'do':
        s.fn();
        break;
      case 'remove':
      case 'elevIn':
        ch.gone = true;
        break;
      default:
        break;
    }
  }
}
