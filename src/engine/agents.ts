// 두 에이전트의 대결.
//
//  · 파산 에이전트  — 위기의 "언제"와 "얼마나 세게"를 골라 가게를 무너뜨리려 한다.
//  · 설계자 에이전트 — 개업 전에는 배치를 다듬고(preOptimize), 위기가 오면 좌석·인력·가격·재료·
//                      인테리어·영업시간을 바꿔 버틴다(respond).
//
// 둘 다 LLM이 아니라 탐색 알고리즘이다. 같은 입력이면 항상 같은 결과가 나온다.

import { type Phase, Shop, type SiteCtx, project } from './finance';
import { opAddBench, opAddKiosk, opAddUnits, opMoveDisplay, opRemoveUnits, opSplitPickup } from './layout';
import { INTENSITY, SCENARIOS } from './scenarios';
import type { ActionId, Attack, Layout, Ops, PreOpId, Projection, Tier } from './types';

// ───────────────────────── 대응 행동 ─────────────────────────

export interface ActionSpec {
  id: ActionId;
  name: string;
  layout: boolean;
  /** 같이 쓰지 않는 반대 행동 */
  anti?: ActionId;
}

export const ACTIONS: ActionSpec[] = [
  { id: 'price+', name: '가격 인상', layout: false, anti: 'price-' },
  { id: 'price-', name: '가격 인하', layout: false, anti: 'price+' },
  { id: 'ingr+', name: '재료 등급 올리기', layout: false, anti: 'ingr-' },
  { id: 'ingr-', name: '재료 등급 낮추기', layout: false, anti: 'ingr+' },
  { id: 'interior+', name: '인테리어 보강', layout: false },
  { id: 'staff+', name: '피크 인력 +1', layout: false, anti: 'staff-' },
  { id: 'staff-', name: '피크 인력 -1', layout: false, anti: 'staff+' },
  { id: 'kiosk', name: '키오스크 도입', layout: true },
  { id: 'seats-', name: '좌석 덜어 내기', layout: true, anti: 'seats+' },
  { id: 'seats+', name: '좌석 늘리기', layout: true, anti: 'seats-' },
  { id: 'hours+', name: '영업시간 연장', layout: false, anti: 'hours-' },
  { id: 'hours-', name: '영업시간 단축', layout: false, anti: 'hours+' },
  { id: 'delivery', name: '배달 시작', layout: false },
];

export const ACTION_BIT: Record<ActionId, number> = Object.fromEntries(ACTIONS.map((a, i) => [a.id, 1 << i])) as Record<ActionId, number>;
export const ACTION_NAME: Record<ActionId, string> = Object.fromEntries(ACTIONS.map((a) => [a.id, a.name])) as Record<ActionId, string>;

export function actsFromMask(mask: number): ActionId[] {
  return ACTIONS.filter((_, i) => (mask & (1 << i)) !== 0).map((a) => a.id);
}

export const PREOPS: Array<{ id: PreOpId; name: string }> = [
  { id: 'budget', name: '예산에 맞춰 인테리어 등급 조정' },
  { id: 'seats-', name: '동선을 막는 좌석 덜어 내기' },
  { id: 'seats--', name: '좌석 크게 줄이기' },
  { id: 'seats+', name: '빈 벽면에 좌석 추가' },
  { id: 'split', name: '픽업대를 주문 줄에서 분리' },
  { id: 'display', name: '입구 앞 진열대를 벽으로' },
  { id: 'bench', name: '대기 벤치 추가' },
  { id: 'kiosk', name: '키오스크 추가' },
  { id: 'staff+', name: '피크 인력 늘리기' },
  { id: 'staff-', name: '피크 인력 줄이기' },
  { id: 'price+', name: '가격대 올리기' },
  { id: 'price-', name: '가격대 낮추기' },
  { id: 'hours+', name: '영업시간 늘리기' },
  { id: 'hours-', name: '영업시간 줄이기' },
  { id: 'delivery', name: '배달 병행' },
];
export const PREOP_BIT: Record<PreOpId, number> = Object.fromEntries(PREOPS.map((a, i) => [a.id, 1 << i])) as Record<PreOpId, number>;
export const PREOP_NAME: Record<PreOpId, string> = Object.fromEntries(PREOPS.map((a) => [a.id, a.name])) as Record<PreOpId, string>;

export function preOpsFromMask(mask: number): PreOpId[] {
  return PREOPS.filter((_, i) => (mask & (1 << i)) !== 0).map((a) => a.id);
}

/** 가게의 한 상태(배치 + 운영) */
export interface State {
  shop: Shop;
  ops: Ops;
  layoutActs: number;
}

type LayoutAct = 'kiosk' | 'seats-' | 'seats+';

/** 한 설계안에서 파생되는 배치 변형을 만들어 두는 작업대 */
export class Lab {
  private cache = new WeakMap<Shop, Map<string, Shop | null>>();
  shopsBuilt = 0;

  constructor(
    readonly sc: SiteCtx,
    readonly seed: number,
  ) {}

  make(layout: Layout, fast = false): Shop {
    this.shopsBuilt += 1;
    return new Shop(this.sc, layout, this.seed, fast);
  }

  step(shop: Shop): number {
    return Math.max(this.sc.bp.flow === 'browse' ? 1 : 2, Math.round(shop.units * 0.2));
  }

  variant(shop: Shop, act: LayoutAct): Shop | null {
    let m = this.cache.get(shop);
    if (!m) {
      m = new Map();
      this.cache.set(shop, m);
    }
    if (m.has(act)) return m.get(act) ?? null;
    const bp = this.sc.bp;
    let next: Layout | null = null;
    if (act === 'kiosk') next = opAddKiosk(shop.layout, shop.nav, bp);
    else if (act === 'seats-') next = opRemoveUnits(shop.layout, shop.nav, bp, this.step(shop));
    else next = opAddUnits(shop.layout, shop.nav, bp, this.sc.site.areaPy, this.step(shop), this.seed);
    let out: Shop | null = null;
    if (next) {
      const s = this.make(next, shop.fast);
      if (s.nav.ok && (act === 'kiosk' || s.units !== shop.units)) out = s;
    }
    m.set(act, out);
    return out;
  }
}

const up = (t: Tier): Tier => Math.min(2, t + 1) as Tier;
const down = (t: Tier): Tier => Math.max(0, t - 1) as Tier;

/** 행동 하나를 적용한 다음 상태와 전환 비용(만원). 적용할 수 없으면 null */
export function applyAction(lab: Lab, st: State, act: ActionId): { st: State; cost: number; rep?: number } | null {
  const { ops, shop } = st;
  const { bp, site } = lab.sc;
  switch (act) {
    case 'price+':
      return ops.price >= 2 ? null : { st: { ...st, ops: { ...ops, price: up(ops.price) } }, cost: 30, rep: -0.04 };
    case 'price-':
      return ops.price <= 0 ? null : { st: { ...st, ops: { ...ops, price: down(ops.price) } }, cost: 30 };
    case 'ingr+':
      return ops.ingredient >= 2 ? null : { st: { ...st, ops: { ...ops, ingredient: up(ops.ingredient) } }, cost: 50 };
    case 'ingr-':
      return ops.ingredient <= 0 ? null : { st: { ...st, ops: { ...ops, ingredient: down(ops.ingredient) } }, cost: 30, rep: -0.05 };
    case 'interior+': {
      if (ops.interior >= 2) return null;
      const next = up(ops.interior);
      // 공사비 + 공사 기간 휴업 손실
      return { st: { ...st, ops: { ...ops, interior: next } }, cost: site.areaPy * (bp.interiorPerPy[next] - bp.interiorPerPy[ops.interior]) * 0.85 + lab.sc.fixedMonthly };
    }
    case 'staff+':
      return ops.staff >= 5 ? null : { st: { ...st, ops: { ...ops, staff: ops.staff + 1 } }, cost: 80 };
    case 'staff-':
      return ops.staff <= 1 ? null : { st: { ...st, ops: { ...ops, staff: ops.staff - 1 } }, cost: 150 };
    case 'hours+':
      return ops.hours >= 2 ? null : { st: { ...st, ops: { ...ops, hours: up(ops.hours) } }, cost: 60 };
    case 'hours-':
      return ops.hours <= 0 ? null : { st: { ...st, ops: { ...ops, hours: down(ops.hours) } }, cost: 0 };
    case 'delivery':
      return ops.delivery || bp.deliveryBase <= 0 ? null : { st: { ...st, ops: { ...ops, delivery: true } }, cost: 80 };
    case 'kiosk':
    case 'seats-':
    case 'seats+': {
      if (st.layoutActs >= 1) return null;
      const v = lab.variant(shop, act);
      if (!v) return null;
      const cost = act === 'kiosk' ? 350 : act === 'seats-' ? 40 : Math.max(0, v.units - shop.units) * bp.furniturePerSeat + 50;
      return { st: { shop: v, ops, layoutActs: st.layoutActs + 1 }, cost };
    }
    default:
      return null;
  }
}

/** 위기 발생 다음 달부터 한 달에 하나씩 행동을 적용한 타임라인 */
export function phasesFor(lab: Lab, base: State, acts: readonly ActionId[], onset: number): Phase[] {
  const phases: Phase[] = [{ from: 1, shop: base.shop, ops: base.ops, cost: 0 }];
  let cur = base;
  acts.forEach((act, k) => {
    const r = applyAction(lab, cur, act);
    if (!r) return;
    cur = r.st;
    phases.push({ from: onset + 1 + k, shop: cur.shop, ops: cur.ops, cost: r.cost, rep: r.rep });
  });
  return phases;
}

export function evalPlan(lab: Lab, base: State, acts: readonly ActionId[], atk: Attack, detail = false): Projection {
  return project(lab.sc, phasesFor(lab, base, acts, atk.onset), atk, detail);
}

// ───────────────────────── 파산 에이전트 ─────────────────────────

/** 주어진 설계·대응 계획을 가장 아프게 하는 발생 시점을 고른다 */
export function worstOnset(lab: Lab, base: State, acts: readonly ActionId[], scn: number, intensity: number): { atk: Attack; proj: Projection } {
  const S = SCENARIOS[scn]!;
  let best: { atk: Attack; proj: Projection } | null = null;
  for (const onset of S.onsets) {
    const atk: Attack = { scn, onset, intensity };
    const proj = evalPlan(lab, base, acts, atk);
    if (!best || proj.score < best.proj.score) best = { atk, proj };
  }
  return best!;
}

// ───────────────────────── 설계자 에이전트: 위기 대응 ─────────────────────────

const MIN_GAIN = 300; // 이보다 작게 나아지는 행동은 하지 않는다(만원)
const MAX_ACTS = 3;

function candidates(acts: readonly ActionId[]): ActionId[] {
  const used = new Set(acts);
  return ACTIONS.filter((a) => !used.has(a.id) && !(a.anti && used.has(a.anti))).map((a) => a.id);
}

export interface CellOut {
  before: Projection;
  after: Projection;
  atkB: Attack;
  atkA: Attack;
  acts: ActionId[];
  rounds: number;
}

/**
 * 설계안 하나 × 위기 하나.
 * 라운드마다 파산 에이전트가 강도를 올리고 최악의 시점을 고르면, 설계자가 대응 행동을 하나 더한다.
 * 마지막 수는 파산 에이전트가 둔다(최종 계획을 최고 강도에서 가장 아픈 시점으로 다시 친다).
 */
export function runCell(lab: Lab, raw: State, prop: State, scn: number): CellOut {
  const iMax = INTENSITY[INTENSITY.length - 1]!;
  const wb = worstOnset(lab, raw, [], scn, iMax);
  if (scn === 0) {
    const wa = worstOnset(lab, prop, [], scn, iMax);
    return { before: wb.proj, after: wa.proj, atkB: wb.atk, atkA: wa.atk, acts: [], rounds: 0 };
  }

  let acts: ActionId[] = [];
  let rounds = 0;
  for (let r = 0; r < INTENSITY.length; r++) {
    const intensity = INTENSITY[r]!;
    let cur = worstOnset(lab, prop, acts, scn, intensity);
    let added = 0;
    while (added < 1 && acts.length < MAX_ACTS) {
      let bestAct: ActionId | null = null;
      let bestScore = cur.proj.score + MIN_GAIN;
      for (const act of candidates(acts)) {
        const trial = [...acts, act];
        // 적용 불가한 행동은 계획 길이가 늘지 않는다
        const phases = phasesFor(lab, prop, trial, cur.atk.onset);
        if (phases.length !== trial.length + 1) continue;
        const p = project(lab.sc, phases, cur.atk);
        if (p.score > bestScore) {
          bestScore = p.score;
          bestAct = act;
        }
      }
      if (!bestAct) break;
      // 다른 시점으로 쳐도 나아지는지 확인
      const next = worstOnset(lab, prop, [...acts, bestAct], scn, intensity);
      if (next.proj.score < cur.proj.score + MIN_GAIN) break;
      acts = [...acts, bestAct];
      cur = next;
      added += 1;
    }
    if (added > 0) rounds += 1;
  }

  let wa = worstOnset(lab, prop, acts, scn, iMax);
  if (acts.length > 0) {
    const plain = worstOnset(lab, prop, [], scn, iMax);
    if (plain.proj.score > wa.proj.score) {
      wa = plain;
      acts = [];
      rounds = 0;
    }
  }
  return { before: wb.proj, after: wa.proj, atkB: wb.atk, atkA: wa.atk, acts, rounds };
}

// ───────────────────────── 설계자 에이전트: 개업 전 다듬기 ─────────────────────────

/** 개업 전 평가에 쓰는 작은 시험 세트: 기준 + 러시 + 경쟁점 + 주원료 급등 */
const SUITE: Attack[] = [
  { scn: 0, onset: 3, intensity: 1 },
  { scn: 1, onset: 4, intensity: 1.15 },
  { scn: 6, onset: 6, intensity: 1.15 },
  { scn: 4, onset: 6, intensity: 1.15 },
];

export function suiteScore(lab: Lab, st: State): number {
  let s = 0;
  for (const atk of SUITE) s += project(lab.sc, [{ from: 1, shop: st.shop, ops: st.ops, cost: 0 }], atk).score;
  return s / SUITE.length;
}

interface PreCand {
  id: PreOpId;
  /** 배치를 바꾸는 후보(곡선을 새로 재야 해서 비싸다) */
  layout: boolean;
  anti?: PreOpId;
  /** 여러 번 적용할 수 있는가 */
  repeat?: boolean;
  make: (st: State) => State | null;
}

export interface PreResult {
  prop: State;
  ops: PreOpId[];
}

const PRE_GAIN = 300;
const PRE_MAX = 7;

/**
 * 개업 전 다듬기. 원안(초보 설계)에서 출발해, 시험 세트 점수가 오르는 수정을 하나씩 받아들인다.
 * 배치(좌석·픽업대·진열·키오스크)와 운영(인력·영업시간·배달·가격대 한 단계)을 본다.
 * 재료·인테리어 등급은 그 설계안의 "콘셉트"라서 손대지 않는다(예산이 모자랄 때만 인테리어를 내린다).
 */
export function preOptimize(lab: Lab, raw: State): PreResult {
  const { sc } = lab;
  const bp = sc.bp;
  const applied: PreOpId[] = [];

  // 1) 예산: 개업 자금이 모자라거나 운영자금이 두 달치도 안 되면 인테리어 등급부터 내린다
  let ops = raw.ops;
  const tight = (o: Ops): boolean => {
    const f = raw.shop.funding(o.interior);
    return !f.feasible || f.reserve < 2 * sc.fixedMonthly;
  };
  while (ops.interior > 0 && tight(ops)) ops = { ...ops, interior: (ops.interior - 1) as Tier };
  if (ops !== raw.ops) applied.push('budget');

  // 2) 빠른 곡선으로 후보를 비교한다
  const fastOf = new Map<Layout, Shop>();
  const fast = (layout: Layout): Shop => {
    let s = fastOf.get(layout);
    if (!s) {
      s = lab.make(layout, true);
      fastOf.set(layout, s);
    }
    return s;
  };
  const viaLayout = (fn: (shop: Shop) => Layout | null) => (st: State): State | null => {
    const next = fn(st.shop);
    if (!next) return null;
    const shop = fast(next);
    return shop.nav.ok ? { ...st, shop } : null;
  };
  const viaOps = (fn: (o: Ops) => Ops | null) => (st: State): State | null => {
    const o = fn(st.ops);
    return o ? { ...st, ops: o } : null;
  };
  const minUnit = bp.flow === 'browse' ? 1 : 2;
  const cands: PreCand[] = [
    { id: 'seats-', layout: true, anti: 'seats+', make: viaLayout((s) => opRemoveUnits(s.layout, s.nav, bp, Math.max(minUnit, Math.round(s.units * 0.15)))) },
    { id: 'seats--', layout: true, anti: 'seats+', make: viaLayout((s) => opRemoveUnits(s.layout, s.nav, bp, Math.max(2 * minUnit, Math.round(s.units * 0.35)))) },
    { id: 'seats+', layout: true, anti: 'seats-', make: viaLayout((s) => opAddUnits(s.layout, s.nav, bp, sc.site.areaPy, Math.max(minUnit, Math.round(s.units * 0.2)), lab.seed)) },
    { id: 'split', layout: true, make: viaLayout((s) => (bp.flow === 'counter' ? opSplitPickup(s.layout, s.nav, bp) : null)) },
    { id: 'display', layout: true, make: viaLayout((s) => opMoveDisplay(s.layout, s.nav, bp)) },
    { id: 'bench', layout: true, make: viaLayout((s) => (bp.flow === 'browse' ? null : opAddBench(s.layout, s.nav, bp))) },
    { id: 'kiosk', layout: true, make: viaLayout((s) => opAddKiosk(s.layout, s.nav, bp)) },
    { id: 'staff+', layout: false, anti: 'staff-', repeat: true, make: viaOps((o) => (o.staff >= 5 ? null : { ...o, staff: o.staff + 1 })) },
    { id: 'staff-', layout: false, anti: 'staff+', repeat: true, make: viaOps((o) => (o.staff <= 1 ? null : { ...o, staff: o.staff - 1 })) },
    { id: 'price+', layout: false, anti: 'price-', make: viaOps((o) => (o.price >= 2 ? null : { ...o, price: up(o.price) })) },
    { id: 'price-', layout: false, anti: 'price+', make: viaOps((o) => (o.price <= 0 ? null : { ...o, price: down(o.price) })) },
    { id: 'hours+', layout: false, anti: 'hours-', make: viaOps((o) => (o.hours >= 2 ? null : { ...o, hours: up(o.hours) })) },
    { id: 'hours-', layout: false, anti: 'hours+', make: viaOps((o) => (o.hours <= 0 ? null : { ...o, hours: down(o.hours) })) },
    { id: 'delivery', layout: false, make: viaOps((o) => (o.delivery || bp.deliveryBase <= 0 ? null : { ...o, delivery: true })) },
  ];

  let cur: State = { shop: fast(raw.shop.layout), ops, layoutActs: 0 };
  let curScore = suiteScore(lab, cur);
  let layoutPool = cands.filter((c) => c.layout);
  for (let pass = 0; pass < PRE_MAX; pass++) {
    let best: { c: PreCand; st: State; score: number } | null = null;
    const promising: PreCand[] = [];
    const pool = [...(pass < 3 ? layoutPool : []), ...cands.filter((c) => !c.layout)];
    for (const c of pool) {
      if (!c.repeat && applied.includes(c.id)) continue;
      if (c.anti && applied.includes(c.anti)) continue;
      const st = c.make(cur);
      if (!st) continue;
      const score = suiteScore(lab, st);
      if (c.layout && score > curScore) promising.push(c);
      if (score > curScore + PRE_GAIN && (!best || score > best.score)) best = { c, st, score };
    }
    if (!best) break;
    cur = best.st;
    curScore = best.score;
    applied.push(best.c.id);
    // 배치 후보는 방금 나아졌던 것만 다음 패스에서 다시 본다
    layoutPool = layoutPool.filter((c) => promising.includes(c) && c !== best!.c);
  }

  // 3) 정밀 곡선으로 다시 확인 — 나빠졌으면 (예산만 맞춘) 원안을 쓴다
  const base: State = { shop: raw.shop, ops, layoutActs: 0 };
  if (cur.shop.layout === raw.shop.layout && cur.ops === ops) return { prop: base, ops: applied };
  const full: State = { shop: cur.shop.layout === raw.shop.layout ? raw.shop : lab.make(cur.shop.layout), ops: cur.ops, layoutActs: 0 };
  if (suiteScore(lab, full) >= suiteScore(lab, base)) return { prop: full, ops: applied };
  return { prop: base, ops: applied.filter((a) => a === 'budget') };
}
