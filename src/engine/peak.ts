// 피크타임 손님 흐름 — 이산 사건 시뮬레이션.
// 같은 코어가 (1) 3D 화면의 실시간 재생과 (2) 1만 시나리오용 고속 계산에 모두 쓰인다.
//
// 자원: 문 · 주문 줄 슬롯 · 주문 지점(POS/키오스크) · 직원 · 제조 슬롯 · 픽업 대기존 · 좌석
// 공간 효과: 픽업 대기가 통로로 넘치면 걷는 사람이 지연되고 제조도 느려진다. 넘침이 한계를 넘으면
//            주문을 마친 손님이 POS 앞을 못 비켜 줄이 멈추고, 줄이 문까지 차면 나가는 사람도 막힌다.

import type { BizParams, FlowParams } from './catalog';
import { EMPTY_PATH, joinPaths, makePath, pointAt, subPath } from './geom';
import { route } from './nav';
import { type Rng, clamp, expo, gauss, hash32, logn, mulberry32, pickWeighted } from './rng';
import type { Curve, Nav, Path, PeakSeries, PeakStats, Pt } from './types';

export const A_STATE = {
  TO_BROWSE: 0,
  BROWSE: 1,
  TO_QUEUE: 2,
  QUEUE: 3,
  ORDERING: 4,
  TO_PICKUP: 5,
  WAIT_PICKUP: 6,
  TO_SEAT: 7,
  SEATED: 8,
  LEAVING: 9,
  WAITLIST: 10,
  OUTSIDE: 11,
  BALK: 12,
} as const;

const EV = {
  ARRIVE: 0,
  BROWSE_AT: 1,
  BROWSE_DONE: 2,
  Q_REACH: 3,
  ORDER_DONE: 4,
  AT_PICK: 5,
  MAKE_DONE: 6,
  PICKED: 7,
  SEATED: 8,
  DWELL_DONE: 9,
  GONE: 10,
  RENEGE: 11,
  SAMPLE: 12,
  TASK_NEW: 13,
  TASK_DONE: 14,
  CLEAN_DONE: 15,
  EXIT_TRY: 16,
  BROWSE_RETRY: 17,
  AT_DOOR: 18,
  FADE: 19,
} as const;

export interface Seg {
  path: Path | null;
  t0: number;
  t1: number;
  at: Pt;
}

export interface Agent {
  id: number;
  g: number;
  dine: boolean;
  state: number;
  tArr: number;
  tJoin: number;
  tReach: number;
  tReady: number;
  tol: number;
  patience: number;
  needMake: boolean;
  items: number;
  server: number;
  zone: number;
  table: number;
  seatIdx: number[];
  plan: number;
  planned: number;
  visited: number;
  bslot: number; // 진열 슬롯 (d * 16 + s)
  tries: number;
  exitTries: number;
  hold: boolean;
  inside: boolean;
  lost: boolean;
  fading: boolean;
  /** 논리적 위치(이동 중이면 목적지). 화면 재생 여부와 무관하게 같아야 한다. */
  pos: Pt;
  seg: Seg;
  seed: number;
}

export interface PeakOpts {
  nav: Nav;
  bp: BizParams;
  staff: number;
  lambda: number; // 명/분
  dineIn: number;
  seed: number;
  seatMode: 'real' | 'unlimited';
  visual?: boolean;
  record?: boolean;
  warmup?: number;
  window?: number;
  tolBoost?: number;
  outside?: number;
  dwellMult?: number;
  fallback?: number;
}

class EvQ {
  T: number[] = [];
  Y: number[] = [];
  A: number[] = [];
  private h: number[] = [];
  get size(): number {
    return this.h.length;
  }
  push(t: number, ty: number, a: number): void {
    const id = this.T.length;
    this.T.push(t);
    this.Y.push(ty);
    this.A.push(a);
    const h = this.h;
    const T = this.T;
    let i = h.length;
    h.push(id);
    while (i > 0) {
      const p = (i - 1) >> 1;
      const pid = h[p]!;
      if (T[pid]! <= t) break; // 같은 시각이면 먼저 넣은 것이 앞
      h[i] = pid;
      i = p;
    }
    h[i] = id;
  }
  peekT(): number {
    return this.T[this.h[0]!]!;
  }
  pop(): number {
    const h = this.h;
    const T = this.T;
    const top = h[0]!;
    const last = h.pop()!;
    const n = h.length;
    if (n > 0) {
      const lt = T[last]!;
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n) {
          const a = h[c]!;
          const b = h[c + 1]!;
          if (T[b]! < T[a]! || (T[b]! === T[a]! && b < a)) c += 1;
        }
        const cid = h[c]!;
        if (T[cid]! > lt || (T[cid]! === lt && cid > last)) break;
        h[i] = cid;
        i = c;
      }
      h[i] = last;
    }
    return top;
  }
  /** 오래 도는 실시간 재생에서 풀 배열이 끝없이 커지지 않게 정리 */
  compact(): void {
    if (this.T.length < 20000) return;
    const ids = [...this.h].sort((a, b) => a - b);
    const map = new Map<number, number>();
    const T: number[] = [];
    const Y: number[] = [];
    const A: number[] = [];
    ids.forEach((id, k) => {
      map.set(id, k);
      T.push(this.T[id]!);
      Y.push(this.Y[id]!);
      A.push(this.A[id]!);
    });
    this.h = this.h.map((id) => map.get(id)!);
    this.T = T;
    this.Y = Y;
    this.A = A;
  }
}

interface Task {
  dur: number;
  table: number; // 청소할 테이블(-1이면 일반 서빙)
  t0: number;
}

const narrow = (w: number): number => (w >= 1.8 ? 0.15 : w >= 1.5 ? 0.35 : w >= 1.2 ? 0.6 : w >= 0.9 ? 1.0 : 1.5);

export class PeakSim {
  readonly nav: Nav;
  readonly bp: BizParams;
  readonly fp: FlowParams;
  readonly staff: number;
  readonly visual: boolean;
  t = 0;
  agents = new Map<number, Agent>();
  queue: Agent[] = [];
  /** 픽업을 기다리는 인원(명) */
  waiters = 0;
  /** 나가려다 줄에 막혀 선 인원(명) */
  blockedExit = 0;
  doneParties = 0;
  donePax = 0;
  lostPax = 0;
  arrivedPax = 0;
  series: PeakSeries | null = null;
  /** 최근 이탈 표시용 (실시간 화면) */
  events: Array<{ t: number; kind: 'balk' | 'served'; pt: Pt; reason?: string }> = [];

  private o: Required<Omit<PeakOpts, 'nav' | 'bp'>>;
  private rng: Rng;
  private q = new EvQ();
  private nextId = 1;
  private partyRate: number;
  private w0: number;
  private w1: number;
  private lastT = 0;
  private busy: boolean[];
  private workersFree: number;
  private busyOrder = 0;
  private making = 0;
  private orders: Agent[] = [];
  private zoneTaken: number[];
  private zonePts: Pt[];
  private tableFree: number[];
  private tableDirty: boolean[];
  private seatTaken: boolean[][];
  private browseTaken: boolean[][];
  private waitlist: Agent[] = [];
  private outsideQ: Agent[] = [];
  private inStore = 0;
  private doorFreeAt = 0;
  private tasks: Task[] = [];
  private seatedPax = 0;
  private capIn: number;
  private outside: number;
  private P: number;
  private plugLimit: number;
  private narrowQ: number;
  private narrowP: number;
  private cMax: number;
  private standCap: number;
  private v: number;
  // 통계
  private sArr = 0;
  private sServed = 0;
  private sLost = [0, 0, 0, 0, 0]; // queue, door, seat, renege, crowd
  private waitsQ: number[] = [];
  private waitsT: number[] = [];
  private qInt = 0;
  private pInt = 0;
  private overT = 0;
  private seatInt = 0;
  private holdSec = 0;
  private peakQ = 0;
  private peakP = 0;
  private taskWait = 0;
  private taskN = 0;

  constructor(opts: PeakOpts) {
    const { nav, bp } = opts;
    const fp = bp.flowP;
    this.nav = nav;
    this.bp = bp;
    this.fp = fp;
    this.staff = Math.max(1, Math.round(opts.staff));
    this.visual = opts.visual === true;
    this.o = {
      staff: this.staff,
      lambda: opts.lambda,
      dineIn: opts.dineIn,
      seed: opts.seed,
      seatMode: opts.seatMode,
      visual: this.visual,
      record: opts.record === true,
      warmup: opts.warmup ?? fp.warmup,
      window: opts.window ?? fp.window,
      tolBoost: opts.tolBoost ?? 0,
      outside: opts.outside ?? fp.outside,
      dwellMult: opts.dwellMult ?? 1,
      fallback: opts.fallback ?? bp.fallback,
    };
    this.rng = mulberry32(opts.seed);
    let meanG = 0;
    fp.party.forEach((p, i) => (meanG += p * (i + 1)));
    this.partyRate = opts.lambda / 60 / meanG;
    this.w0 = this.o.warmup;
    this.w1 = this.o.warmup + this.o.window;
    this.busy = nav.order.map(() => false);
    this.workersFree = this.staff;
    this.zonePts = nav.pickup ? [...nav.pickup.zone, ...nav.pickup.overflow] : [];
    this.zoneTaken = this.zonePts.map(() => 0);
    this.tableFree = nav.tables.map((tb) => (tb.reachable ? tb.cap : 0));
    this.tableDirty = nav.tables.map(() => false);
    this.seatTaken = nav.tables.map((tb) => tb.seats.map(() => false));
    this.browseTaken = nav.displays.map((d) => d.slots.map(() => false));
    this.capIn = nav.queue.capIn;
    this.outside = this.o.outside;
    this.P = nav.pickup ? nav.pickup.cap : 0;
    this.plugLimit = 2 + Math.floor(nav.m.aislePickup / 0.45);
    this.narrowQ = narrow(nav.m.aisleQueue);
    this.narrowP = narrow(nav.m.aislePickup);
    const posCount = nav.order.filter((x) => x.kind === 'pos').length;
    this.cMax = this.staff === 1 ? 1 : Math.max(1, Math.min(posCount, this.staff - 1));
    this.standCap = Math.max(4, Math.floor(nav.m.standCap * 0.45));
    this.v = fp.walkSpeed;
    if (this.o.record) this.series = { t: [], queue: [], pickup: [], served: [], arrivals: [], lost: [] };

    if (nav.ok) {
      if (this.o.seatMode === 'real' && bp.dwellMin > 0) this.preSeat();
      if (this.partyRate > 0) this.q.push(expo(this.rng, 1 / this.partyRate), EV.ARRIVE, 0);
    }
    if (this.o.record) this.q.push(0, EV.SAMPLE, 0);
  }

  // ───────────── 외부 API ─────────────

  advance(to: number): void {
    const q = this.q;
    while (q.size > 0 && q.peekT() <= to) {
      const id = q.pop();
      const te = q.T[id]!;
      this.accum(te);
      this.t = te;
      this.handle(q.Y[id]!, q.A[id]!);
    }
    this.accum(to);
    this.t = to;
    if (this.visual) {
      q.compact();
      if (this.events.length > 40) this.events.splice(0, this.events.length - 40);
    }
  }

  run(): PeakStats {
    this.advance(this.w1);
    return this.stats();
  }

  get pickupCount(): number {
    return this.waiters;
  }
  get overflow(): number {
    return Math.max(0, this.waiters + this.blockedExit - this.peff());
  }
  get queueCap(): number {
    return this.capIn;
  }
  get seatedCount(): number {
    return this.seatedPax;
  }
  get busyWorkers(): number {
    return this.staff - this.workersFree;
  }
  get waitlistCount(): number {
    return this.waitlist.length + this.outsideQ.length;
  }

  /** 에이전트의 현재 위치 (실시간 화면) */
  posOf(a: Agent, t: number): Pt {
    const s = a.seg;
    if (!s.path || s.path.len <= 0 || t >= s.t1) return s.at;
    if (t <= s.t0) return s.path.pts[0] ?? s.at;
    const u = (t - s.t0) / (s.t1 - s.t0);
    return pointAt(s.path, s.path.len * u);
  }

  stats(): PeakStats {
    const win = Math.max(1e-6, Math.min(this.t, this.w1) - this.w0);
    const lost = this.sLost.reduce((a, b) => a + b, 0);
    const pct = (arr: number[], p: number): number => {
      if (arr.length === 0) return 0;
      const s = [...arr].sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
    };
    const mean = (arr: number[]): number => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
    let inSystem = 0;
    for (const a of this.agents.values()) if (!a.lost && a.state !== A_STATE.SEATED && a.state !== A_STATE.LEAVING) inSystem += a.g;
    return {
      arrivals: this.sArr,
      served: this.sServed,
      lost,
      lostQueue: this.sLost[0]!,
      lostDoor: this.sLost[1]!,
      lostSeat: this.sLost[2]!,
      lostRenege: this.sLost[3]!,
      lostCrowd: this.sLost[4]!,
      conv: this.sArr > 0 ? Math.min(1, this.sServed / this.sArr) : 1,
      servedRate: this.sServed / (win / 60),
      waitQ: mean(this.waitsQ),
      waitQ90: pct(this.waitsQ, 0.9),
      waitTotal: mean(this.waitsT),
      waitTotal90: pct(this.waitsT, 0.9),
      peakQueue: this.peakQ,
      meanQueue: this.qInt / win,
      peakPickup: this.peakP,
      meanPickup: this.pInt / win,
      holdSec: this.holdSec,
      overflowFrac: this.overT / win,
      inSystem,
      seatUtil: this.nav.m.seats > 0 ? this.seatInt / win / this.nav.m.seats : 0,
      windowSec: win,
    };
  }

  /** 테이블 서비스 지연 평균(s) */
  get serviceDelay(): number {
    return this.taskN > 0 ? this.taskWait / this.taskN : 0;
  }

  // ───────────── 내부 ─────────────

  private inWin(): boolean {
    return this.t >= this.w0 && this.t < this.w1;
  }

  private accum(to: number): void {
    const a = Math.max(this.lastT, this.w0);
    const b = Math.min(to, this.w1);
    if (b > a) {
      const dt = b - a;
      this.qInt += this.queue.length * dt;
      this.pInt += this.waiters * dt;
      this.seatInt += this.seatedPax * dt;
      if (this.overflow > 0) this.overT += dt;
    }
    this.lastT = to;
  }

  private peff(): number {
    if (this.P <= 0) return 0;
    let used = 0;
    const n = this.queue.length;
    for (const k of this.nav.conflicts.queueInZone) if (k < n) used += 1;
    return Math.max(1, this.P - used);
  }

  private occupied(slots: number[]): number {
    let c = 0;
    const n = this.queue.length;
    for (const k of slots) if (k < n) c += 1;
    return c;
  }

  private conflict(kind: 'entry' | 'pick' | 'exit'): number {
    const over = Math.min(8, this.overflow);
    const c = this.nav.conflicts;
    if (kind === 'exit') return this.occupied(c.exitSlots) * 1.1 * this.narrowQ + over * 0.9 * this.narrowP;
    if (kind === 'pick') return this.occupied(c.pickSlots) * 0.9 * this.narrowQ + over * 0.7 * this.narrowP;
    return c.entryThroughPick ? over * 0.6 * this.narrowP : 0;
  }

  private passDoor(at: number): number {
    const start = Math.max(at, this.doorFreeAt);
    this.doorFreeAt = start + 1.2 / this.nav.m.doorCap;
    let d = start - at;
    if (this.nav.m.entryGap < 1.2 && this.queue.length >= Math.max(1, this.capIn)) d += 1.5;
    return d;
  }

  private newAgent(g: number): Agent {
    const id = this.nextId++;
    const a: Agent = {
      id, g, dine: false, state: A_STATE.TO_QUEUE, tArr: this.t, tJoin: this.t, tReach: this.t, tReady: -1,
      tol: 99, patience: 1e9, needMake: false, items: 1, server: -1, zone: -1, table: -1, seatIdx: [],
      plan: 0, planned: 0, visited: 0, bslot: -1, tries: 0, exitTries: 0, hold: false, inside: false, lost: false, fading: false,
      pos: this.nav.entrance,
      seg: { path: null, t0: this.t, t1: this.t, at: this.nav.entrance }, seed: hash32(this.o.seed, 'a', id),
    };
    this.agents.set(id, a);
    return a;
  }

  private setWalk(a: Agent, path: Path, dur: number): void {
    if (!this.visual) return;
    const end = path.pts[path.pts.length - 1] ?? a.seg.at;
    a.seg = { path, t0: this.t, t1: this.t + Math.max(0.05, dur), at: end };
  }

  private setStand(a: Agent, at: Pt): void {
    if (!this.visual) return;
    a.seg = { path: null, t0: this.t, t1: this.t, at };
  }

  private here(a: Agent): Pt {
    return this.visual ? this.posOf(a, this.t) : a.seg.at;
  }

  /**
   * 걷는 거리 추정. 시간 계산에는 항상 이 값을 쓴다(직선거리 × 우회 계수).
   * 실제 경로 탐색은 화면에 그릴 때만 하므로, 재생 여부가 결과를 바꾸지 않는다.
   */
  private walkLen(a: Pt, b: Pt): number {
    return Math.hypot(a.x - b.x, a.z - b.z) * 1.25;
  }

  private slotPt(k: number): Pt {
    const s = this.nav.queue.slots;
    if (k < s.length) return s[k]!;
    const door = this.nav.entrance;
    const n = k - s.length;
    return { x: door.x + 0.55 * (n % 2 === 0 ? 1 : -1) * (0.3 + Math.floor(n / 2) * 0.5), z: this.nav.plate.D + 0.5 + 0.55 * Math.floor(n / 2) };
  }

  private handle(ty: number, id: number): void {
    switch (ty) {
      case EV.ARRIVE:
        return this.onArrive();
      case EV.SAMPLE:
        return this.onSample();
      case EV.TASK_DONE:
        this.workersFree += 1;
        return this.dispatch();
      case EV.CLEAN_DONE:
        this.workersFree += 1;
        this.tableDirty[id] = false;
        this.tableFree[id] = this.nav.tables[id]!.cap;
        this.seatWaiting();
        return this.dispatch();
      default:
        break;
    }
    const a = this.agents.get(id);
    if (!a) return;
    switch (ty) {
      case EV.BROWSE_AT:
        a.state = A_STATE.BROWSE;
        this.q.push(this.t + logn(this.rng, this.fp.browseTime, 0.5), EV.BROWSE_DONE, a.id);
        return;
      case EV.BROWSE_DONE:
        return this.onBrowseDone(a);
      case EV.BROWSE_RETRY:
        return this.goBrowse(a, a.pos, 0);
      case EV.Q_REACH:
        if (a.state === A_STATE.TO_QUEUE) {
          a.state = A_STATE.QUEUE;
          this.dispatch();
        }
        return;
      case EV.ORDER_DONE:
        return this.onOrderDone(a);
      case EV.AT_PICK:
        a.state = A_STATE.WAIT_PICKUP;
        if (a.tReady >= 0) this.q.push(this.t + this.fp.handoff, EV.PICKED, a.id);
        return;
      case EV.MAKE_DONE:
        this.workersFree += 1;
        this.making -= 1;
        a.tReady = this.t;
        if (a.state === A_STATE.WAIT_PICKUP) this.q.push(this.t + this.fp.handoff, EV.PICKED, a.id);
        return this.dispatch();
      case EV.PICKED:
        return this.onPicked(a);
      case EV.SEATED:
        return this.onSeated(a);
      case EV.DWELL_DONE:
        return this.onDwellDone(a);
      case EV.EXIT_TRY:
        return this.leave(a, a.pos);
      case EV.AT_DOOR:
        this.q.push(this.t + this.passDoor(this.t), EV.GONE, a.id);
        return;
      case EV.GONE:
        return this.onGone(a);
      case EV.FADE:
        this.agents.delete(a.id);
        return;
      case EV.RENEGE:
        return this.onRenege(a);
      case EV.TASK_NEW:
        if (a.state === A_STATE.SEATED) {
          this.tasks.push({ dur: this.fp.taskServe, table: -1, t0: this.t });
          this.dispatch();
        }
        return;
      default:
        return;
    }
  }

  private onSample(): void {
    const s = this.series;
    if (!s) return;
    s.t.push(this.t);
    // 테이블형은 계산 줄이 없다 — 자리를 기다리는 일행 수를 남긴다
    s.queue.push(this.bp.flow === 'table' ? this.waitlistCount : this.queue.length);
    s.pickup.push(this.waiters);
    s.served.push(this.donePax);
    s.arrivals.push(this.arrivedPax);
    s.lost.push(this.lostPax);
    this.q.push(this.t + 5, EV.SAMPLE, 0);
  }

  private onArrive(): void {
    const fp = this.fp;
    this.q.push(this.t + expo(this.rng, 1 / this.partyRate), EV.ARRIVE, 0);
    const g = 1 + pickWeighted(this.rng, fp.party);
    const a = this.newAgent(g);
    a.tol = Math.round(fp.tolQueue + this.o.tolBoost + fp.tolSd * gauss(this.rng));
    a.patience = fp.patience * (0.7 + 0.6 * this.rng());
    this.arrivedPax += g;
    if (this.inWin()) this.sArr += g;
    if (this.bp.flow === 'counter') this.arriveCounter(a);
    else if (this.bp.flow === 'browse') this.arriveBrowse(a);
    else this.arriveTable(a);
  }

  // ── 카운터 주문형 (카페·베이커리)

  private arriveCounter(a: Agent): void {
    const fp = this.fp;
    const rng = this.rng;
    a.dine = rng() < this.o.dineIn;
    a.needMake = fp.makeShare >= 1 || rng() < fp.makeShare;
    a.items = Math.max(1, Math.floor(a.g * fp.itemsPerPax + rng()));
    const willBrowse = this.nav.displays.length > 0 && (fp.browseProb >= 1 || rng() < fp.browseProb);
    const n = this.queue.length;
    if (n >= this.capIn + this.outside) return this.balk(a, 1);
    const tol = a.tol - (n >= this.capIn ? 2 : 0);
    if (n > tol) return this.balk(a, 0);
    // 픽업 대기가 통로로 넘쳐 입구 쪽이 붐비면, 줄이 짧아도 발길을 돌린다
    const crowd = 0.5 * this.overflow + (this.nav.conflicts.entryThroughPick ? 0.35 * this.waiters : 0);
    if (crowd > 0 && n + crowd > tol) return this.balk(a, 4);
    if (a.dine && this.o.seatMode === 'real') {
      const ti = this.findTable(a.g);
      if (ti < 0) {
        if (rng() < this.o.fallback) a.dine = false;
        else return this.balk(a, 2);
      } else {
        this.takeTable(a, ti);
      }
    }
    const dd = this.passDoor(this.t);
    if (willBrowse) this.goBrowse(a, this.nav.entrance, dd);
    else this.joinQueue(a, null, dd);
  }

  private joinQueue(a: Agent, from: Pt | null, extra: number): void {
    const nav = this.nav;
    const k = this.queue.length;
    this.queue.push(a);
    a.tJoin = this.t;
    const target = this.slotPt(k);
    const upto = nav.paths.toOrder.len - (0.75 + 0.6 * k);
    const len = from === null ? (upto > 0.2 ? upto : 1.2) : this.walkLen(from, target);
    const dur = Math.max(0.6, len / this.v) + extra + this.conflict('entry');
    a.state = A_STATE.TO_QUEUE;
    a.tReach = this.t + dur;
    a.pos = target;
    if (this.visual) {
      if (from === null) this.setWalk(a, upto > 0.2 ? subPath(nav.paths.toOrder, 0, upto) : makePath([{ x: nav.entrance.x, z: nav.plate.D + 1.2 }, target]), dur);
      else this.setWalk(a, joinPaths(makePath([this.here(a)]), route(nav, from, target)), dur);
    }
    this.q.push(a.tReach, EV.Q_REACH, a.id);
    this.q.push(this.t + a.patience, EV.RENEGE, a.id);
    if (this.queue.length > this.peakQ && this.inWin()) this.peakQ = this.queue.length;
  }

  private pickServer(): number {
    const order = this.nav.order;
    for (let i = 0; i < order.length; i++) {
      if (this.busy[i]) continue;
      if (order[i]!.kind === 'pos') {
        if (this.workersFree <= 0 || this.busyOrder >= this.cMax) continue;
        // 혼자 일할 땐 밀린 제조가 2건 이상이면 제조부터
        if (this.staff === 1 && this.orders.length >= 2) continue;
        return i;
      }
      return i;
    }
    return -1;
  }

  private dispatch(): void {
    for (;;) {
      const head = this.queue[0];
      if (!head || head.state !== A_STATE.QUEUE) break;
      const sv = this.pickServer();
      if (sv < 0) break;
      this.queue.shift();
      this.startOrder(head, sv);
    }
    const fp = this.fp;
    while (this.orders.length > 0 && this.workersFree > 0 && this.making < fp.machineSlots) {
      const a = this.orders.shift()!;
      this.workersFree -= 1;
      this.making += 1;
      const slow = 1 + Math.min(0.4, 0.04 * this.overflow);
      const dur = logn(this.rng, fp.makeTime * Math.pow(a.items, 0.85), fp.makeCv) * slow;
      this.q.push(this.t + dur, EV.MAKE_DONE, a.id);
    }
    while (this.tasks.length > 0 && this.workersFree > 0) {
      const task = this.tasks.shift()!;
      this.workersFree -= 1;
      this.taskWait += this.t - task.t0;
      this.taskN += 1;
      if (task.table >= 0) this.q.push(this.t + task.dur, EV.CLEAN_DONE, task.table);
      else this.q.push(this.t + task.dur, EV.TASK_DONE, 0);
    }
  }

  private startOrder(a: Agent, sv: number): void {
    const fp = this.fp;
    const op = this.nav.order[sv]!;
    this.busy[sv] = true;
    a.server = sv;
    a.state = A_STATE.ORDERING;
    a.pos = op.pt;
    const kiosk = op.kind === 'kiosk';
    if (!kiosk) {
      this.workersFree -= 1;
      this.busyOrder += 1;
    }
    const base = kiosk ? fp.kioskTime * (1 + 0.15 * (a.g - 1)) : fp.orderTime + fp.orderPerExtra * (a.g - 1);
    const dur = 1.2 + logn(this.rng, base, fp.orderCv);
    this.q.push(this.t + dur, EV.ORDER_DONE, a.id);
    if (this.inWin()) this.waitsQ.push(this.t - a.tJoin);
    if (this.visual) {
      this.setWalk(a, makePath([this.here(a), op.pt]), 1.2);
      this.queue.forEach((b, k) => {
        if (b.state === A_STATE.QUEUE) this.setWalk(b, makePath([this.here(b), this.slotPt(k)]), 0.7);
        else if (b.seg.path) {
          const t1 = b.seg.t1;
          b.seg = { path: makePath([this.here(b), this.slotPt(k)]), t0: this.t, t1: Math.max(this.t + 0.3, t1), at: this.slotPt(k) };
        }
      });
    }
  }

  private onOrderDone(a: Agent): void {
    const op = this.nav.order[a.server]!;
    const needPick = this.bp.flow === 'counter' && a.needMake;
    if (needPick && this.waiters + this.blockedExit - this.peff() >= this.plugLimit) {
      // 픽업 앞이 꽉 막혀 POS 앞을 못 비킨다 → 주문 줄이 멈춘다
      a.hold = true;
      if (this.inWin()) this.holdSec += 1;
      this.q.push(this.t + 1, EV.ORDER_DONE, a.id);
      return;
    }
    a.hold = false;
    this.busy[a.server] = false;
    if (op.kind === 'pos') {
      this.workersFree += 1;
      this.busyOrder -= 1;
    }
    if (needPick) {
      this.orders.push(a);
      this.waiters += a.g;
      if (this.waiters > this.peakP && this.inWin()) this.peakP = this.waiters;
      const zi = this.zoneTaken.indexOf(0);
      a.zone = zi;
      if (zi >= 0) this.zoneTaken[zi] = a.id;
      const spot = zi >= 0 ? this.zonePts[zi]! : (this.nav.pickup?.pt ?? op.pt);
      const base = this.nav.paths.toPickup ?? EMPTY_PATH;
      const dur = Math.max(0.8, base.len / this.v) + this.conflict('pick');
      a.state = A_STATE.TO_PICKUP;
      a.pos = this.nav.pickup?.pt ?? op.pt;
      if (this.visual) this.setWalk(a, joinPaths(makePath([op.pt]), base, makePath([spot])), dur);
      this.q.push(this.t + dur, EV.AT_PICK, a.id);
    } else {
      this.served(a);
      if (this.bp.flow === 'browse') this.leave(a, op.pt);
      else this.afterServe(a, op.pt);
    }
    this.dispatch();
  }

  private onPicked(a: Agent): void {
    this.waiters -= a.g;
    if (a.zone >= 0) this.zoneTaken[a.zone] = 0;
    a.zone = -1;
    this.served(a);
    this.afterServe(a, this.nav.pickup?.pt ?? this.nav.entrance);
  }

  private served(a: Agent): void {
    this.doneParties += 1;
    this.donePax += a.g;
    if (this.inWin()) {
      this.sServed += a.g;
      this.waitsT.push(this.t - a.tArr);
    }
  }

  private afterServe(a: Agent, from: Pt): void {
    if (a.dine && this.o.seatMode === 'unlimited') {
      a.state = A_STATE.TO_SEAT;
      this.q.push(this.t + 3, EV.GONE, a.id);
      return;
    }
    if (a.dine && a.table >= 0) {
      const tb = this.nav.tables[a.table]!;
      const dur = Math.max(0.8, this.walkLen(from, tb.access) / this.v) + this.conflict('exit') * 0.5;
      a.state = A_STATE.TO_SEAT;
      a.pos = tb.access;
      if (this.visual) this.setWalk(a, joinPaths(makePath([this.here(a)]), route(this.nav, from, tb.access), makePath([tb.seats[a.seatIdx[0] ?? 0] ?? tb.access])), dur);
      this.q.push(this.t + dur, EV.SEATED, a.id);
      return;
    }
    this.leave(a, from);
  }

  private leave(a: Agent, from: Pt): void {
    const nav = this.nav;
    a.pos = from;
    const blocked = nav.sameDoor && nav.m.doorCap === 1 && this.queue.length >= Math.max(1, this.capIn);
    if (blocked && a.exitTries < 20) {
      // 줄 꼬리가 문을 막고 있다 — 비켜 줄 때까지 안에서 기다린다
      if (a.exitTries === 0) this.blockedExit += a.g;
      a.exitTries += 1;
      a.hold = true;
      if (this.inWin()) this.holdSec += 1;
      this.q.push(this.t + 1, EV.EXIT_TRY, a.id);
      return;
    }
    const squeeze = a.exitTries >= 20 ? 6 : 0;
    if (a.exitTries > 0) this.blockedExit -= a.g;
    a.exitTries = 0;
    a.hold = false;
    const main = nav.paths.toExit;
    const mainStart = main.pts[0];
    const useMain = main.len > 0 && mainStart !== undefined && Math.hypot(mainStart.x - from.x, mainStart.z - from.z) < 0.9;
    const walk = Math.max(0.8, (useMain ? main.len : this.walkLen(from, nav.exit)) / this.v) + this.conflict('exit') + squeeze;
    a.state = A_STATE.LEAVING;
    a.pos = nav.exit;
    if (this.visual) this.setWalk(a, joinPaths(makePath([this.here(a)]), useMain ? main : route(nav, from, nav.exit)), walk);
    this.q.push(this.t + walk, EV.AT_DOOR, a.id);
  }

  /** 가게를 나간 순간의 처리. 화면 재생 중이면 문 밖으로 걸어 나가는 모습만 잠깐 남긴다. */
  private onGone(a: Agent): void {
    this.exitLogical(a);
    if (this.visual && !a.fading) {
      a.fading = true;
      const from = this.here(a);
      const out: Pt = { x: this.nav.exit.x + (a.seed % 2 === 0 ? 0.8 : -0.8), z: this.nav.plate.D + 1.6 };
      a.seg = { path: makePath([from, out]), t0: this.t, t1: this.t + 1.3, at: out };
      this.q.push(this.t + 1.3, EV.FADE, a.id);
      return;
    }
    this.agents.delete(a.id);
  }

  private exitLogical(a: Agent): void {
    if (!a.inside) return;
    this.inStore -= a.g;
    a.inside = false;
    this.admitWaiting();
  }

  private balk(a: Agent, reason: number): void {
    a.lost = true;
    this.lostPax += a.g;
    if (this.inWin()) this.sLost[reason] = this.sLost[reason]! + a.g;
    this.releaseTable(a);
    if (this.visual) {
      const door = this.nav.entrance;
      const D = this.nav.plate.D;
      const side = a.seed % 2 === 0 ? 1 : -1;
      a.state = A_STATE.BALK;
      a.seg = { path: makePath([{ x: door.x, z: D + 0.5 }, { x: door.x + side * 2.2, z: D + 1.3 }]), t0: this.t, t1: this.t + 2.4, at: { x: door.x + side * 2.2, z: D + 1.3 } };
      this.events.push({ t: this.t, kind: 'balk', pt: { x: door.x, z: D + 0.3 }, reason: ['줄이 길어서', '입구가 막혀서', '자리가 없어서', '기다리다 지쳐서', '매장이 붐벼서'][reason] });
      a.fading = true;
      this.q.push(this.t + 2.4, EV.FADE, a.id);
    } else {
      this.agents.delete(a.id);
    }
  }

  private onRenege(a: Agent): void {
    if (a.state === A_STATE.TO_QUEUE || a.state === A_STATE.QUEUE) {
      const i = this.queue.indexOf(a);
      if (i < 0) return;
      this.queue.splice(i, 1);
      if (this.visual) this.queue.forEach((b, k) => b.state === A_STATE.QUEUE && this.setWalk(b, makePath([this.here(b), this.slotPt(k)]), 0.7));
      this.loseInside(a, 3);
      this.dispatch();
    } else if (a.state === A_STATE.WAITLIST) {
      const i = this.waitlist.indexOf(a);
      if (i >= 0) this.waitlist.splice(i, 1);
      this.loseInside(a, 3);
    } else if (a.state === A_STATE.OUTSIDE) {
      const i = this.outsideQ.indexOf(a);
      if (i >= 0) this.outsideQ.splice(i, 1);
      this.loseInside(a, 3);
    }
  }

  /** 이미 들어와 있던 손님이 포기하고 나간다 */
  private loseInside(a: Agent, reason: number): void {
    a.lost = true;
    this.lostPax += a.g;
    if (this.inWin()) this.sLost[reason] = this.sLost[reason]! + a.g;
    this.releaseTable(a);
    this.exitLogical(a);
    if (this.visual) {
      const nav = this.nav;
      const from = this.here(a);
      const out: Pt = { x: nav.exit.x, z: nav.plate.D + 1.4 };
      const path = from.z > nav.plate.D ? makePath([from, { x: from.x + 2, z: from.z + 0.8 }]) : joinPaths(makePath([from]), route(nav, from, nav.exit), makePath([out]));
      a.state = A_STATE.BALK;
      a.fading = true;
      const dur = Math.max(1.5, path.len / this.v);
      a.seg = { path, t0: this.t, t1: this.t + dur, at: path.pts[path.pts.length - 1] ?? out };
      this.events.push({ t: this.t, kind: 'balk', pt: from, reason: '기다리다 지쳐서' });
      this.q.push(this.t + dur, EV.FADE, a.id);
    } else {
      this.agents.delete(a.id);
    }
  }

  // ── 진열 구경

  private goBrowse(a: Agent, from: Pt, extra: number): void {
    const nav = this.nav;
    const nd = nav.displays.length;
    let pick = -1;
    if (nd > 0) {
      const start = Math.floor(this.rng() * nd);
      for (let k = 0; k < nd && pick < 0; k++) {
        const d = (start + k) % nd;
        const s = this.browseTaken[d]!.indexOf(false);
        if (s >= 0) pick = d * 16 + s;
      }
    }
    if (pick < 0) {
      if (this.bp.flow === 'counter') return this.joinQueue(a, from === nav.entrance ? null : from, extra);
      a.tries += 1;
      if (a.tries > 3) {
        a.tries = 0;
        a.plan -= 1;
        if (a.plan <= 0) return this.decideBuy(a, from);
      }
      this.q.push(this.t + 6, EV.BROWSE_RETRY, a.id);
      return;
    }
    const d = pick >> 4;
    const s = pick & 15;
    this.browseTaken[d]![s] = true;
    a.bslot = pick;
    const target = nav.displays[d]!.slots[s]!;
    const dur = Math.max(0.8, this.walkLen(from, target) / this.v) + extra;
    a.state = A_STATE.TO_BROWSE;
    a.pos = target;
    if (this.visual) this.setWalk(a, joinPaths(makePath([this.here(a)]), route(nav, from, target)), dur);
    this.q.push(this.t + dur, EV.BROWSE_AT, a.id);
  }

  private onBrowseDone(a: Agent): void {
    const d = a.bslot >> 4;
    const s = a.bslot & 15;
    const at = this.nav.displays[d]?.slots[s] ?? this.nav.entrance;
    if (a.bslot >= 0 && this.browseTaken[d]) this.browseTaken[d]![s] = false;
    a.bslot = -1;
    a.visited += 1;
    if (this.bp.flow === 'counter') return this.joinQueue(a, at, 0);
    a.plan -= 1;
    if (a.plan > 0) this.goBrowse(a, at, 0);
    else this.decideBuy(a, at);
  }

  // ── 구경형 (팝업·편집숍)

  private arriveBrowse(a: Agent): void {
    const fp = this.fp;
    a.plan = fp.browseMin + Math.floor(this.rng() * (fp.browseMax - fp.browseMin + 1));
    a.planned = a.plan;
    if (this.inStore + a.g > this.standCap) {
      if (this.outsideQ.length < this.outside && this.outsideQ.length <= a.tol) {
        this.outsideQ.push(a);
        a.state = A_STATE.OUTSIDE;
        a.tJoin = this.t;
        this.setStand(a, this.slotPt(this.capIn + this.outsideQ.length));
        this.q.push(this.t + a.patience, EV.RENEGE, a.id);
      } else {
        this.balk(a, 4);
      }
      return;
    }
    this.admit(a);
  }

  private admit(a: Agent): void {
    this.inStore += a.g;
    a.inside = true;
    this.goBrowse(a, this.nav.entrance, this.passDoor(this.t));
  }

  private admitWaiting(): void {
    while (this.outsideQ.length > 0 && this.inStore + this.outsideQ[0]!.g <= this.standCap) this.admit(this.outsideQ.shift()!);
  }

  private decideBuy(a: Agent, from: Pt): void {
    const fp = this.fp;
    const crowd = this.inStore / this.standCap;
    const variety = Math.min(1.25, 0.8 + 0.05 * this.nav.displays.length);
    const p = fp.buyProb * Math.sqrt(a.planned > 0 ? a.visited / a.planned : 0) * (1 - 0.35 * clamp((crowd - 0.6) / 0.4, 0, 1)) * variety;
    if (a.visited > 0 && this.rng() < p) {
      if (this.queue.length > a.tol) return this.loseInside(a, 0);
      this.joinQueue(a, from, 0);
    } else {
      this.leave(a, from);
    }
  }

  // ── 좌석

  private findTable(g: number): number {
    const tabs = this.nav.tables;
    let best = -1;
    let bestCap = 99;
    let shared = -1;
    for (let i = 0; i < tabs.length; i++) {
      const tb = tabs[i]!;
      if (!tb.reachable || this.tableDirty[i]) continue;
      const isShared = tb.kind === 'communal' || tb.kind === 'barseat';
      if (isShared) {
        if (this.tableFree[i]! >= g && shared < 0) shared = i;
      } else if (this.tableFree[i]! >= tb.cap && tb.cap >= g && tb.cap < bestCap) {
        best = i;
        bestCap = tb.cap;
      }
    }
    if (g === 1 && shared >= 0) return shared;
    return best >= 0 ? best : shared;
  }

  private takeTable(a: Agent, ti: number): void {
    const tb = this.nav.tables[ti]!;
    const isShared = tb.kind === 'communal' || tb.kind === 'barseat';
    a.table = ti;
    this.tableFree[ti] = isShared ? this.tableFree[ti]! - a.g : 0;
    this.seatedPax += a.g;
    const taken = this.seatTaken[ti]!;
    a.seatIdx = [];
    for (let s = 0; s < taken.length && a.seatIdx.length < a.g; s++) {
      if (!taken[s]) {
        taken[s] = true;
        a.seatIdx.push(s);
      }
    }
  }

  private releaseTable(a: Agent): void {
    if (a.table < 0) return;
    const ti = a.table;
    const tb = this.nav.tables[ti]!;
    const isShared = tb.kind === 'communal' || tb.kind === 'barseat';
    this.seatedPax -= a.g;
    for (const s of a.seatIdx) this.seatTaken[ti]![s] = false;
    a.seatIdx = [];
    a.table = -1;
    if (isShared) {
      this.tableFree[ti] = Math.min(tb.cap, this.tableFree[ti]! + a.g);
    } else if (this.bp.flow === 'table' && this.fp.taskClean > 0) {
      this.tableDirty[ti] = true;
      this.tasks.push({ dur: this.fp.taskClean, table: ti, t0: this.t });
    } else {
      this.tableFree[ti] = tb.cap;
    }
  }

  private onSeated(a: Agent): void {
    a.state = A_STATE.SEATED;
    const tb = this.nav.tables[a.table];
    if (tb) this.setStand(a, tb.seats[a.seatIdx[0] ?? 0] ?? tb.access);
    const dwell = logn(this.rng, this.bp.dwellMin * 60 * this.o.dwellMult, 0.35);
    this.q.push(this.t + dwell, EV.DWELL_DONE, a.id);
    if (this.bp.flow === 'table') {
      this.tasks.push({ dur: this.fp.taskGreet, table: -1, t0: this.t });
      for (let k = 600; k < dwell - 300; k += 1800) this.q.push(this.t + k, EV.TASK_NEW, a.id);
      this.dispatch();
    }
  }

  private onDwellDone(a: Agent): void {
    const tb = this.nav.tables[a.table];
    const from = tb ? tb.access : this.nav.entrance;
    this.releaseTable(a);
    if (this.bp.flow === 'table') this.dispatch();
    this.seatWaiting();
    this.leave(a, from);
  }

  private preSeat(): void {
    const dwell = this.bp.dwellMin * 60 * this.o.dwellMult;
    const share = this.bp.flow === 'table' ? 1 : this.o.dineIn;
    const target = Math.min(this.nav.m.seats * 0.92, this.o.lambda * share * this.bp.dwellMin * this.o.dwellMult * 0.9);
    let guard = 0;
    while (this.seatedPax < target && guard++ < 200) {
      const g = 1 + pickWeighted(this.rng, this.fp.party);
      const ti = this.findTable(g);
      // 이 일행이 앉을 테이블이 없을 뿐이다 — 다음 일행으로 넘어간다
      if (ti < 0) continue;
      const a = this.newAgent(g);
      a.dine = true;
      a.tArr = -1;
      this.takeTable(a, ti);
      a.state = A_STATE.SEATED;
      const tb = this.nav.tables[ti]!;
      a.seg = { path: null, t0: 0, t1: 0, at: tb.seats[a.seatIdx[0] ?? 0] ?? tb.access };
      this.q.push(this.rng() * dwell, EV.DWELL_DONE, a.id);
    }
  }

  // ── 테이블 서비스형 (와인바)

  private arriveTable(a: Agent): void {
    a.dine = true;
    const ti = this.findTable(a.g);
    if (ti >= 0) {
      this.seatParty(a, ti, this.nav.entrance, this.passDoor(this.t));
      return;
    }
    const cap = Math.max(1, Math.floor(this.nav.waitSlots.length / 2)) + this.outside;
    if (this.waitlist.length < cap && this.waitlist.length <= a.tol) {
      this.waitlist.push(a);
      a.state = A_STATE.WAITLIST;
      a.tJoin = this.t;
      const ws = this.nav.waitSlots;
      this.setStand(a, ws.length > 0 ? ws[(this.waitlist.length - 1) % ws.length]! : this.slotPt(this.waitlist.length));
      this.q.push(this.t + a.patience, EV.RENEGE, a.id);
      if (this.waitlist.length > this.peakQ && this.inWin()) this.peakQ = this.waitlist.length;
    } else {
      this.balk(a, 2);
    }
  }

  private seatParty(a: Agent, ti: number, from: Pt, extra: number): void {
    this.takeTable(a, ti);
    this.served(a);
    if (this.inWin()) this.waitsQ.push(this.t - a.tJoin);
    const tb = this.nav.tables[ti]!;
    const dur = Math.max(0.8, this.walkLen(from, tb.access) / this.v) + extra;
    a.state = A_STATE.TO_SEAT;
    a.pos = tb.access;
    if (this.visual) this.setWalk(a, joinPaths(makePath([this.here(a)]), route(this.nav, from, tb.access), makePath([tb.seats[a.seatIdx[0] ?? 0] ?? tb.access])), dur);
    this.q.push(this.t + dur, EV.SEATED, a.id);
  }

  private seatWaiting(): void {
    if (this.bp.flow !== 'table') return;
    for (let i = 0; i < this.waitlist.length; ) {
      const a = this.waitlist[i]!;
      const ti = this.findTable(a.g);
      if (ti >= 0) {
        this.waitlist.splice(i, 1);
        this.seatParty(a, ti, a.pos, 0);
      } else {
        i += 1;
      }
    }
  }
}

export function simulatePeak(opts: PeakOpts): PeakStats {
  return new PeakSim(opts).run();
}

// ───────────────────────── 응답 곡선 ─────────────────────────

/** 곡선용 관측 구간 — 화면용 10분보다 길게 잡아 잡음을 줄인다 */
function curveWindow(bp: BizParams): { warmup: number; window: number } {
  if (bp.flow === 'table') return { warmup: 0, window: 7200 };
  if (bp.flow === 'browse') return { warmup: 300, window: 1500 };
  return { warmup: 240, window: 1500 };
}

/** 단조 회귀(PAV). 유입이 늘면 전환율은 내려가고 대기는 늘어난다는 구조만 남기고 표본 잡음을 걷어 낸다. */
function isotonic(y: Float32Array, increasing: boolean): void {
  const v: number[] = [];
  const w: number[] = [];
  for (let i = 0; i < y.length; i++) {
    let cv = increasing ? y[i]! : -y[i]!;
    let cw = 1;
    while (v.length > 0 && v[v.length - 1]! > cv) {
      const pv = v.pop()!;
      const pw = w.pop()!;
      cv = (cv * cw + pv * pw) / (cw + pw);
      cw += pw;
    }
    v.push(cv);
    w.push(cw);
  }
  let k = 0;
  for (let b = 0; b < v.length; b++) for (let j = 0; j < w[b]!; j++) y[k++] = increasing ? v[b]! : -v[b]!;
}

/**
 * 유입률 수준별로 피크를 돌려 응답 곡선을 만든다.
 * 처리율은 "유입 × 전환율"로 잡는다(도착 수의 우연한 많고 적음이 그대로 실리지 않도록).
 */
/** 성능 계측(보정 리포트용) */
export const PERF = { curves: 0, runs: 0, ms: 0 };

export function buildCurve(nav: Nav, bp: BizParams, staff: number, levels: readonly number[], seeds: number, seedBase: number, dineIn: number): Curve {
  const t0 = performance.now();
  const n = levels.length;
  const c: Curve = {
    lam: Float32Array.from(levels),
    served: new Float32Array(n),
    wait: new Float32Array(n),
    waitQ: new Float32Array(n),
    hold: new Float32Array(n),
    cap: 0,
  };
  if (!nav.ok) return c;
  const w = curveWindow(bp);
  const conv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let arr = 0;
    let srv = 0;
    let lost = 0;
    let wait = 0;
    let waitQ = 0;
    let hold = 0;
    for (let s = 0; s < seeds; s++) {
      const sim = new PeakSim({
        nav, bp, staff, lambda: levels[i]!, dineIn, seed: hash32(seedBase, i, s),
        seatMode: bp.flow === 'table' ? 'real' : 'unlimited', warmup: w.warmup, window: w.window,
      });
      const st = sim.run();
      arr += st.arrivals;
      srv += st.served;
      lost += st.lost;
      wait += bp.flow === 'table' ? st.waitQ + sim.serviceDelay : st.waitTotal;
      waitQ += st.waitQ;
      hold += st.holdSec / (st.windowSec / 60) + st.overflowFrac * 10;
    }
    conv[i] = arr <= 0 ? 1 : bp.flow === 'counter' ? Math.max(0, 1 - lost / arr) : Math.min(1, srv / arr);
    c.wait[i] = wait / seeds;
    c.waitQ[i] = waitQ / seeds;
    c.hold[i] = hold / seeds;
  }
  isotonic(conv, false);
  isotonic(c.wait, true);
  isotonic(c.waitQ, true);
  isotonic(c.hold, true);
  for (let i = 0; i < n; i++) {
    c.served[i] = levels[i]! * conv[i]!;
    if (c.served[i]! > c.cap) c.cap = c.served[i]!;
  }
  PERF.curves += 1;
  PERF.runs += n * seeds;
  PERF.ms += performance.now() - t0;
  return c;
}

function seg(c: Curve, lam: number): [number, number] {
  const L = c.lam;
  const n = L.length;
  if (lam <= L[0]!) return [-1, 0];
  if (lam >= L[n - 1]!) return [n - 1, 0];
  let i = 0;
  while (i < n - 2 && lam > L[i + 1]!) i += 1;
  return [i, (lam - L[i]!) / (L[i + 1]! - L[i]!)];
}

/**
 * 한 번의 구간 탐색으로 처리율·대기·정체를 함께 읽는다 (out = [served, wait, hold]).
 * curveServed / curveWait / curveHold 를 각각 부른 것과 같은 값을 낸다.
 */
export function curveAt(c: Curve, lam: number, out: Float64Array): void {
  const L = c.lam;
  const n = L.length;
  if (n === 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return;
  }
  if (lam <= L[0]!) {
    out[0] = lam <= 0 ? 0 : (lam * c.served[0]!) / L[0]!;
    out[1] = c.wait[0]!;
    out[2] = c.hold[0]!;
    return;
  }
  if (lam >= L[n - 1]!) {
    out[0] = c.served[n - 1]!;
    out[1] = c.wait[n - 1]!;
    out[2] = c.hold[n - 1]!;
    return;
  }
  let i = 0;
  while (i < n - 2 && lam > L[i + 1]!) i += 1;
  const t = (lam - L[i]!) / (L[i + 1]! - L[i]!);
  out[0] = c.served[i]! + (c.served[i + 1]! - c.served[i]!) * t;
  out[1] = c.wait[i]! + (c.wait[i + 1]! - c.wait[i]!) * t;
  out[2] = c.hold[i]! + (c.hold[i + 1]! - c.hold[i]!) * t;
}

/** 유입률 lam(명/분)에서의 처리율(명/분) */
export function curveServed(c: Curve, lam: number): number {
  if (c.lam.length === 0 || lam <= 0) return 0;
  const [i, t] = seg(c, lam);
  if (i < 0) return (lam * c.served[0]!) / c.lam[0]!;
  if (t === 0) return c.served[i]!;
  return c.served[i]! + (c.served[i + 1]! - c.served[i]!) * t;
}

export function curveWait(c: Curve, lam: number): number {
  if (c.lam.length === 0) return 0;
  const [i, t] = seg(c, lam);
  if (i < 0) return c.wait[0]!;
  if (t === 0) return c.wait[i]!;
  return c.wait[i]! + (c.wait[i + 1]! - c.wait[i]!) * t;
}

export function curveHold(c: Curve, lam: number): number {
  if (c.lam.length === 0) return 0;
  const [i, t] = seg(c, lam);
  if (i < 0) return c.hold[0]!;
  if (t === 0) return c.hold[i]!;
  return c.hold[i]! + (c.hold[i + 1]! - c.hold[i]!) * t;
}
