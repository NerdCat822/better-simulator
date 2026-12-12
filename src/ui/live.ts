// 실시간 피크 재생. 3D 탭과 실험실이 같은 방식으로 가게를 "열어" 본다.
import { useSyncExternalStore } from 'react';
import { A_STATE, PeakSim, REGIMES, buildNav, clamp, makeSiteCtx, standardPeak, verifySeed } from '../engine';
import type { BizParams, Layout, Nav, Ops, PeakOpts, PeakSeries, PeakStats, Site } from '../engine';

export interface PeakSetup {
  nav: Nav;
  bp: BizParams;
  /** 이 상황의 유입(명/분) */
  lambda: number;
  staff: number;
  dineIn: number;
  hour: number;
  weekend: boolean;
  tolBoost: number;
  outside: number | null;
}

/** 배치 + 운영 + 피크 상황(숫자 키 1~6) → 시뮬레이션 조건 */
export function peakSetup(site: Site, layout: Layout, ops: Ops, regime: number): PeakSetup {
  const sc = makeSiteCtx(site);
  const r = REGIMES[regime] ?? REGIMES[0]!;
  const pk = standardPeak(sc, ops);
  return {
    nav: buildNav(layout, sc.bp),
    bp: sc.bp,
    lambda: pk.lambda * r.lamMult,
    staff: Math.max(1, ops.staff + r.staffDelta),
    dineIn: sc.bp.flow === 'table' ? 1 : sc.dine > 0 ? clamp(sc.dine + r.dineShift, 0.05, 0.95) : 0,
    hour: pk.hour,
    weekend: pk.weekend,
    tolBoost: r.tolBoost,
    outside: r.outside,
  };
}

export function simOpts(s: PeakSetup, seed: number): PeakOpts {
  const o: PeakOpts = { nav: s.nav, bp: s.bp, staff: s.staff, lambda: s.lambda, dineIn: s.dineIn, seed, seatMode: 'real', tolBoost: s.tolBoost };
  if (s.outside !== null) o.outside = s.outside;
  return o;
}

/** 화면에 흘려 보내는 현재 상태 */
export interface LiveSnap {
  ok: boolean;
  t: number;
  done: number;
  lost: number;
  arrived: number;
  queue: number;
  queueCap: number;
  /** 문 밖에 선 일행(카운터형: 줄이 실내를 넘친 만큼, 그 외: 입장 대기) */
  outside: number;
  pickup: number;
  pickupCap: number;
  overflow: number;
  seated: number;
  seats: number;
  busy: number;
  staff: number;
  inside: number;
  holding: number;
}

export const EMPTY_SNAP: LiveSnap = {
  ok: false, t: 0, done: 0, lost: 0, arrived: 0, queue: 0, queueCap: 0, outside: 0, pickup: 0, pickupCap: 0, overflow: 0, seated: 0, seats: 0, busy: 0, staff: 0, inside: 0,
  holding: 0,
};

/** 한 번의 재생. React 밖에서 프레임마다 step()으로 밀고, 화면은 구독해서 가끔만 다시 그린다. */
export class LiveRun {
  sim: PeakSim | null = null;
  setup: PeakSetup | null = null;
  private snapNow: LiveSnap = EMPTY_SNAP;
  private subs = new Set<() => void>();
  private base = { t: 0, done: 0, lost: 0, arrived: 0 };
  private acc = 0;

  /** 조건이 바뀌면 처음부터 다시. 텅 빈 가게에서 시작하지 않도록 잠깐 미리 돌려 둔다. */
  reset(setup: PeakSetup | null, seed: number): void {
    this.setup = setup;
    this.sim = null;
    this.acc = 0;
    if (setup && setup.nav.ok) {
      const sim = new PeakSim({ ...simOpts(setup, seed), visual: true });
      sim.advance(setup.bp.flow === 'table' ? 90 : 150);
      this.base = { t: sim.t, done: sim.donePax, lost: sim.lostPax, arrived: sim.arrivedPax };
      this.sim = sim;
    }
    this.publish();
  }

  step(dt: number, speed: number): void {
    const sim = this.sim;
    if (!sim || speed <= 0) return;
    sim.advance(sim.t + dt * speed);
    this.acc += dt;
    if (this.acc >= 0.2) {
      this.acc = 0;
      this.publish();
    }
  }

  private publish(): void {
    const sim = this.sim;
    const s = this.setup;
    if (!sim || !s) {
      this.snapNow = { ...EMPTY_SNAP, staff: s?.staff ?? 0, seats: s?.nav.m.seats ?? 0 };
    } else {
      const nav = s.nav;
      const counter = s.bp.flow === 'counter';
      const table = s.bp.flow === 'table';
      const q = table ? sim.waitlistCount : sim.queue.length;
      const cap = table ? nav.m.waitCap : nav.queue.capIn;
      let inside = 0;
      let holding = 0;
      for (const a of sim.agents.values()) {
        if (a.fading || a.state === A_STATE.OUTSIDE || a.state === A_STATE.BALK) continue;
        inside += a.g;
        if (a.hold) holding += a.g;
      }
      this.snapNow = {
        ok: true,
        t: sim.t - this.base.t,
        done: sim.donePax - this.base.done,
        lost: sim.lostPax - this.base.lost,
        arrived: sim.arrivedPax - this.base.arrived,
        queue: q,
        queueCap: cap,
        outside: counter ? Math.max(0, q - cap) : table ? 0 : sim.waitlistCount,
        pickup: sim.pickupCount,
        pickupCap: nav.pickup ? nav.pickup.cap : 0,
        overflow: sim.overflow,
        seated: sim.seatedCount,
        seats: nav.m.seats,
        busy: sim.busyWorkers,
        staff: s.staff,
        inside,
        holding,
      };
    }
    for (const fn of this.subs) fn();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };

  get = (): LiveSnap => this.snapNow;
}

export function useLive(run: LiveRun): LiveSnap {
  return useSyncExternalStore(run.subscribe, run.get);
}

/** 같은 조건을 화면 없이 끝까지 돌린 결과(지표 카드용). 검증 16항과 같은 시드를 써서, 표준 피크에서는 검증 결과와 숫자가 일치한다. */
export interface PeakReport {
  stats: PeakStats;
  series: PeakSeries | null;
  warmup: number;
  window: number;
}

const SUM_KEYS: Array<keyof PeakStats> = [
  'arrivals', 'served', 'lost', 'lostQueue', 'lostDoor', 'lostSeat', 'lostRenege', 'lostCrowd', 'conv', 'servedRate', 'waitQ', 'waitQ90', 'waitTotal', 'waitTotal90',
  'peakQueue', 'meanQueue', 'peakPickup', 'meanPickup', 'holdSec', 'overflowFrac', 'inSystem', 'seatUtil', 'windowSec',
];

export function peakReport(setup: PeakSetup, seed: number, runs = 3): PeakReport | null {
  if (!setup.nav.ok) return null;
  const all: PeakStats[] = [];
  const recs: PeakSeries[] = [];
  for (let k = 0; k < runs; k++) {
    const sim = new PeakSim({ ...simOpts(setup, verifySeed(seed, k)), record: true });
    all.push(sim.run());
    if (sim.series) recs.push(sim.series);
  }
  const stats = { ...all[0]! };
  for (const key of SUM_KEYS) {
    let s = 0;
    for (const r of all) s += r[key];
    stats[key] = s / all.length;
  }
  // 곡선도 같은 시각끼리 평균한다(5초 간격 표본)
  let series: PeakSeries | null = null;
  if (recs.length > 0) {
    const n = recs.reduce((m, r) => Math.min(m, r.t.length), Infinity);
    const mean = (pick: (r: PeakSeries) => number[]): number[] => Array.from({ length: n }, (_, i) => recs.reduce((acc, r) => acc + pick(r)[i]!, 0) / recs.length);
    series = { t: recs[0]!.t.slice(0, n), queue: mean((r) => r.queue), pickup: mean((r) => r.pickup), served: mean((r) => r.served), arrivals: mean((r) => r.arrivals), lost: mean((r) => r.lost) };
  }
  const fp = setup.bp.flowP;
  return { stats, series, warmup: fp.warmup, window: fp.window };
}
