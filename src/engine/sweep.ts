// 500개 설계안 × 20개 위기 = 1만 시나리오.
// 설계안 f의 계산은 다른 설계안과 독립이라 워커 여러 개가 구간을 나눠 돌린다.
// 결과는 타입드 배열로 주고받는다. 셀 번호는 i = scn × F + f.

import { Lab, type State, ACTION_BIT, PREOP_BIT, phasesFor, preOptimize, runCell } from './agents';
import { BIZ_ORDER } from './catalog';
import { HORIZON, type SiteCtx, makeSiteCtx, project, standardPeak } from './finance';
import { generateLayout, sampleGenes } from './layout';
import { curveWait } from './peak';
import { hash32 } from './rng';
import { N_SCN } from './scenarios';
import type { ActionId, Attack, BizType, Design, District, Genes, Ops, PreOpId, Projection, Site } from './types';
import { verifyDesign } from './verify';

export const N_FAM = 500;

/** 셀당 바이트 필드 */
export const CU = { statusB: 0, statusA: 1, monthB: 2, monthA: 3, causeB: 4, causeA: 5, onsetB: 6, onsetA: 7, rounds: 8, bepB: 9, bepA: 10 } as const;
export const CU_N = 11;
/** 셀당 실수 필드 (만원) */
export const CF = { cumB: 0, cumA: 1, netB: 2, netA: 3, cashB: 4, cashA: 5, revB: 6, revA: 7 } as const;
export const CF_N = 8;
/** 설계안당 필드 */
export const FM = {
  arch: 0, density: 1, seatsB: 2, seatsA: 3, staffB: 4, staffA: 5, capB: 6, capA: 7, waitB: 8, waitA: 9, aisleB: 10, aisleA: 11,
  qCapB: 12, qCapA: 13, pCapB: 14, pCapA: 15, capexB: 16, capexA: 17, peakB: 18, peakA: 19, preOps: 20, opsB: 21, opsA: 22, okB: 23,
} as const;
export const FM_N = 24;

export const encodeOps = (o: Ops): number => o.price + 3 * o.ingredient + 9 * o.interior + 27 * o.hours + (o.delivery ? 81 : 0);
export const decodeOps = (v: number, staff: number): Ops => ({
  staff,
  price: (v % 3) as Ops['price'],
  ingredient: (Math.floor(v / 3) % 3) as Ops['ingredient'],
  interior: (Math.floor(v / 9) % 3) as Ops['interior'],
  hours: (Math.floor(v / 27) % 3) as Ops['hours'],
  delivery: v >= 81,
});

export interface Family {
  f: number;
  genes: Genes;
  lab: Lab;
  raw: State;
  prop: State;
  preOps: PreOpId[];
}

export function opsOfGenes(g: Genes): Ops {
  return { staff: g.staff, price: g.price, ingredient: g.ingredient, interior: g.interior, hours: g.hours, delivery: g.delivery };
}

export function curveSeed(seed: number): number {
  return hash32(seed, 'crv');
}

export function buildFamily(sc: SiteCtx, f: number, seed: number): Family {
  const { site } = sc;
  const genes = sampleGenes(f, seed, site.biz);
  const layout = generateLayout(site.biz, site.areaPy, site.aspect, genes);
  const lab = new Lab(sc, curveSeed(seed));
  const raw: State = { shop: lab.make(layout), ops: opsOfGenes(genes), layoutActs: 0 };
  const pre = preOptimize(lab, raw);
  return { f, genes, lab, raw, prop: pre.prop, preOps: pre.ops };
}

export interface Chunk {
  f0: number;
  f1: number;
  u8: Uint8Array;
  f32: Float32Array;
  acts: Uint16Array;
  fam: Float32Array;
}

export function newChunk(f0: number, f1: number): Chunk {
  const n = f1 - f0;
  return { f0, f1, u8: new Uint8Array(n * N_SCN * CU_N), f32: new Float32Array(n * N_SCN * CF_N), acts: new Uint16Array(n * N_SCN), fam: new Float32Array(n * FM_N) };
}

function famMetrics(sc: SiteCtx, st: State): { cap: number; wait: number; peak: number } {
  const peak = standardPeak(sc, st.ops).lambda;
  const c = st.shop.curve(st.ops.staff);
  return { cap: c.cap, wait: curveWait(c, peak), peak };
}

/** 설계안 하나를 20개 위기에 돌려 chunk의 k번째 칸에 적는다 */
export function runFamilyInto(sc: SiteCtx, f: number, seed: number, out: Chunk, k: number): void {
  const fam = buildFamily(sc, f, seed);
  const { raw, prop, lab } = fam;
  for (let s = 0; s < N_SCN; s++) {
    const c = runCell(lab, raw, prop, s);
    const at = k * N_SCN + s;
    const u = at * CU_N;
    out.u8[u + CU.statusB] = c.before.status;
    out.u8[u + CU.statusA] = c.after.status;
    out.u8[u + CU.monthB] = c.before.collapseMonth;
    out.u8[u + CU.monthA] = c.after.collapseMonth;
    out.u8[u + CU.causeB] = c.before.cause;
    out.u8[u + CU.causeA] = c.after.cause;
    out.u8[u + CU.onsetB] = c.atkB.onset;
    out.u8[u + CU.onsetA] = c.atkA.onset;
    out.u8[u + CU.rounds] = c.rounds;
    out.u8[u + CU.bepB] = c.before.bep;
    out.u8[u + CU.bepA] = c.after.bep;
    const x = at * CF_N;
    out.f32[x + CF.cumB] = c.before.cum36;
    out.f32[x + CF.cumA] = c.after.cum36;
    out.f32[x + CF.netB] = c.before.avgNet12;
    out.f32[x + CF.netA] = c.after.avgNet12;
    out.f32[x + CF.cashB] = c.before.minCash;
    out.f32[x + CF.cashA] = c.after.minCash;
    out.f32[x + CF.revB] = c.before.avgRev;
    out.f32[x + CF.revA] = c.after.avgRev;
    let mask = 0;
    for (const a of c.acts) mask |= ACTION_BIT[a];
    out.acts[at] = mask;
  }
  const mb = famMetrics(sc, raw);
  const ma = famMetrics(sc, prop);
  const fb = raw.shop.funding(raw.ops.interior);
  const fa = prop.shop.funding(prop.ops.interior);
  const o = k * FM_N;
  let pre = 0;
  for (const p of fam.preOps) pre |= PREOP_BIT[p];
  const v: Record<keyof typeof FM, number> = {
    arch: fam.genes.arch, density: fam.genes.seatDensity,
    seatsB: raw.shop.units, seatsA: prop.shop.units, staffB: raw.ops.staff, staffA: prop.ops.staff,
    capB: mb.cap, capA: ma.cap, waitB: mb.wait, waitA: ma.wait,
    aisleB: raw.shop.nav.m.aisleMin, aisleA: prop.shop.nav.m.aisleMin,
    qCapB: raw.shop.nav.m.queueCap, qCapA: prop.shop.nav.m.queueCap, pCapB: raw.shop.nav.m.pickupCap, pCapA: prop.shop.nav.m.pickupCap,
    capexB: fb.capex.total, capexA: fa.capex.total, peakB: mb.peak, peakA: ma.peak,
    preOps: pre, opsB: encodeOps(raw.ops), opsA: encodeOps(prop.ops), okB: fb.feasible ? 1 : 0,
  };
  for (const key of Object.keys(FM) as Array<keyof typeof FM>) out.fam[o + FM[key]] = v[key];
}

export function runRange(site: Site, seed: number, f0: number, f1: number, onFamily?: (done: number) => void): Chunk {
  const sc = makeSiteCtx(site);
  const out = newChunk(f0, f1);
  for (let f = f0; f < f1; f++) {
    runFamilyInto(sc, f, seed, out, f - f0);
    onFamily?.(f - f0 + 1);
  }
  return out;
}

// ───────────────────────── 합친 결과 ─────────────────────────

export interface SweepResult {
  F: number;
  S: number;
  seed: number;
  u8: Uint8Array;
  f32: Float32Array;
  acts: Uint16Array;
  fam: Float32Array;
  done: Uint8Array; // 설계안별 완료 여부
  nDone: number;
}

export function newResult(F: number, seed: number): SweepResult {
  return {
    F, S: N_SCN, seed,
    u8: new Uint8Array(F * N_SCN * CU_N), f32: new Float32Array(F * N_SCN * CF_N), acts: new Uint16Array(F * N_SCN),
    fam: new Float32Array(F * FM_N), done: new Uint8Array(F), nDone: 0,
  };
}

/** 워커가 보낸 구간을 전체 결과(셀 번호 i = s × F + f)에 끼워 넣는다 */
export function mergeChunk(res: SweepResult, ch: Chunk): void {
  const { F } = res;
  for (let f = ch.f0; f < ch.f1; f++) {
    const k = f - ch.f0;
    for (let s = 0; s < N_SCN; s++) {
      const src = k * N_SCN + s;
      const dst = s * F + f;
      res.u8.set(ch.u8.subarray(src * CU_N, (src + 1) * CU_N), dst * CU_N);
      res.f32.set(ch.f32.subarray(src * CF_N, (src + 1) * CF_N), dst * CF_N);
      res.acts[dst] = ch.acts[src]!;
    }
    res.fam.set(ch.fam.subarray(k * FM_N, (k + 1) * FM_N), f * FM_N);
    if (!res.done[f]) {
      res.done[f] = 1;
      res.nDone += 1;
    }
  }
}

export const cellU = (r: SweepResult, i: number, field: number): number => r.u8[i * CU_N + field]!;
export const cellF = (r: SweepResult, i: number, field: number): number => r.f32[i * CF_N + field]!;
export const famV = (r: SweepResult, f: number, field: number): number => r.fam[f * FM_N + field]!;

export interface SweepStats {
  cells: number;
  survB: number;
  survA: number;
  margB: number;
  margA: number;
  collB: number;
  collA: number;
  rescued: number; // 원안 폐업 → 제안안 생존·위태
  worsened: number;
  byScn: Array<{ n: number; survB: number; survA: number }>;
  byArch: Array<{ n: number; survB: number; survA: number }>;
  medCumA: number;
  medCumB: number;
}

export function statsOf(r: SweepResult): SweepStats {
  const st: SweepStats = {
    cells: 0, survB: 0, survA: 0, margB: 0, margA: 0, collB: 0, collA: 0, rescued: 0, worsened: 0,
    byScn: Array.from({ length: r.S }, () => ({ n: 0, survB: 0, survA: 0 })),
    byArch: Array.from({ length: 5 }, () => ({ n: 0, survB: 0, survA: 0 })),
    medCumA: 0, medCumB: 0,
  };
  const cumA: number[] = [];
  const cumB: number[] = [];
  for (let f = 0; f < r.F; f++) {
    if (!r.done[f]) continue;
    const arch = Math.min(4, famV(r, f, FM.arch));
    for (let s = 0; s < r.S; s++) {
      const i = s * r.F + f;
      const b = cellU(r, i, CU.statusB);
      const a = cellU(r, i, CU.statusA);
      st.cells += 1;
      if (b === 2) st.survB += 1;
      else if (b === 1) st.margB += 1;
      else st.collB += 1;
      if (a === 2) st.survA += 1;
      else if (a === 1) st.margA += 1;
      else st.collA += 1;
      if (b === 0 && a > 0) st.rescued += 1;
      if (b > 0 && a === 0) st.worsened += 1;
      const sc = st.byScn[s]!;
      sc.n += 1;
      if (b === 2) sc.survB += 1;
      if (a === 2) sc.survA += 1;
      const ar = st.byArch[arch]!;
      ar.n += 1;
      if (b === 2) ar.survB += 1;
      if (a === 2) ar.survA += 1;
      cumA.push(cellF(r, i, CF.cumA));
      cumB.push(cellF(r, i, CF.cumB));
    }
  }
  const med = (a: number[]): number => {
    if (a.length === 0) return 0;
    a.sort((x, y) => x - y);
    return a[Math.floor(a.length / 2)]!;
  };
  st.medCumA = med(cumA);
  st.medCumB = med(cumB);
  return st;
}

export interface FamRank {
  f: number;
  surv: number; // 20개 위기 중 생존 수
  alive: number; // 생존 + 위태
  cum: number; // 평균 36개월 누적
  worst: number; // 최악 위기의 누적
}

/** 제안안 기준 설계안 순위: 생존 수 → 버틴 수 → 평균 누적 순익 */
export function rankFamilies(r: SweepResult): FamRank[] {
  const out: FamRank[] = [];
  for (let f = 0; f < r.F; f++) {
    if (!r.done[f]) continue;
    let surv = 0;
    let alive = 0;
    let cum = 0;
    let worst = Infinity;
    for (let s = 0; s < r.S; s++) {
      const i = s * r.F + f;
      const a = cellU(r, i, CU.statusA);
      if (a === 2) surv += 1;
      if (a > 0) alive += 1;
      const c = cellF(r, i, CF.cumA);
      cum += c;
      if (c < worst) worst = c;
    }
    out.push({ f, surv, alive, cum: cum / r.S, worst });
  }
  out.sort((a, b) => b.surv - a.surv || b.alive - a.alive || b.cum - a.cum || a.f - b.f);
  return out;
}

// ───────────────────────── 셀 하나 자세히 ─────────────────────────

export interface CellDetail {
  f: number;
  scn: number;
  genes: Genes;
  raw: Design;
  prop: Design;
  preOps: PreOpId[];
  before: Projection;
  after: Projection;
  /** 위기가 없었을 때의 제안안(비교선) */
  calm: Projection;
  atkB: Attack;
  atkA: Attack;
  acts: Array<{ t: number; act: ActionId; cost: number }>;
  rounds: number;
  m: { capB: number; capA: number; waitB: number; waitA: number; peakB: number; peakA: number };
}

export function designOf(sc: SiteCtx, st: State, arch: number): Design {
  return { arch, name: sc.bp.archNames[Math.min(arch, sc.bp.archNames.length - 1)] ?? '', layout: st.shop.layout, ops: st.ops };
}

export function inspectCell(site: Site, seed: number, f: number, scn: number): CellDetail {
  const sc = makeSiteCtx(site);
  const fam = buildFamily(sc, f, seed);
  const c = runCell(fam.lab, fam.raw, fam.prop, scn);
  const before = project(sc, [{ from: 1, shop: fam.raw.shop, ops: fam.raw.ops, cost: 0 }], c.atkB, true);
  const phases = phasesFor(fam.lab, fam.prop, c.acts, c.atkA.onset);
  const after = project(sc, phases, c.atkA, true);
  const calm = project(sc, [{ from: 1, shop: fam.prop.shop, ops: fam.prop.ops, cost: 0 }], null, true);
  const mb = famMetrics(sc, fam.raw);
  const ma = famMetrics(sc, fam.prop);
  return {
    f, scn, genes: fam.genes,
    raw: designOf(sc, fam.raw, fam.genes.arch),
    prop: designOf(sc, fam.prop, fam.genes.arch),
    preOps: fam.preOps,
    before, after, calm, atkB: c.atkB, atkA: c.atkA,
    acts: phases.slice(1).map((p, k) => ({ t: p.from, act: c.acts[k]!, cost: p.cost })),
    rounds: c.rounds,
    m: { capB: mb.cap, capA: ma.cap, waitB: mb.wait, waitA: ma.wait, peakB: mb.peak, peakA: ma.peak },
  };
}

// ───────────────────────── 설계안 하나의 20개 위기 전부 ─────────────────────────

export interface FamilyFan {
  f: number;
  /** 위기별 월말 누적 손익(만원) — [scn × HORIZON + (t − 1)]. 폐업한 뒤의 달은 NaN */
  cumB: Float32Array;
  cumA: Float32Array;
  statusB: number[];
  statusA: number[];
  monthB: number[];
  monthA: number[];
  onsetA: number[];
  acts: ActionId[][];
  /** 개업 시점의 누적 손익(= −매몰 투자) */
  startB: number;
  startA: number;
}

export function inspectFamily(site: Site, seed: number, f: number): FamilyFan {
  const sc = makeSiteCtx(site);
  const fam = buildFamily(sc, f, seed);
  const H = HORIZON;
  const out: FamilyFan = {
    f, cumB: new Float32Array(N_SCN * H).fill(NaN), cumA: new Float32Array(N_SCN * H).fill(NaN),
    statusB: [], statusA: [], monthB: [], monthA: [], onsetA: [], acts: [],
    startB: -fam.raw.shop.funding(fam.raw.ops.interior).capex.sunk,
    startA: -fam.prop.shop.funding(fam.prop.ops.interior).capex.sunk,
  };
  for (let s = 0; s < N_SCN; s++) {
    const c = runCell(fam.lab, fam.raw, fam.prop, s);
    const before = project(sc, [{ from: 1, shop: fam.raw.shop, ops: fam.raw.ops, cost: 0 }], c.atkB, true);
    const after = project(sc, phasesFor(fam.lab, fam.prop, c.acts, c.atkA.onset), c.atkA, true);
    for (const r of before.rows ?? []) out.cumB[s * H + r.t - 1] = r.cum;
    for (const r of after.rows ?? []) out.cumA[s * H + r.t - 1] = r.cum;
    out.statusB.push(before.status);
    out.statusA.push(after.status);
    out.monthB.push(before.collapseMonth);
    out.monthA.push(after.collapseMonth);
    out.onsetA.push(c.atkA.onset);
    out.acts.push(c.acts);
  }
  return out;
}

// ───────────────────────── 상위 설계안 검증(최적안 고르기) ─────────────────────────

export interface Vet {
  f: number;
  passed: number;
  total: number;
  /** 통과하지 못한 항목 id */
  fails: string[];
}

/** 설계안 f의 제안안을 검증 16항에 올린다 */
export function vetFamily(site: Site, seed: number, f: number): Vet {
  const sc = makeSiteCtx(site);
  const fam = buildFamily(sc, f, seed);
  const v = verifyDesign(site, designOf(sc, fam.prop, fam.genes.arch), seed);
  return { f, passed: v.passed, total: v.total, fails: v.checks.filter((c) => !c.pass).map((c) => c.id) };
}

/** 순위표(위에서부터)에서 검증을 모두 통과한 첫 설계. 없으면 통과 수가 가장 많은 것(같으면 순위가 높은 것) */
export function pickVetted(vets: readonly Vet[]): number {
  let best = -1;
  let bestPass = -1;
  for (const v of vets) {
    if (v.passed === v.total) return v.f;
    if (v.passed > bestPass) {
      bestPass = v.passed;
      best = v.f;
    }
  }
  return best;
}

// ───────────────────────── 직접 고친 설계 평가 ─────────────────────────

export interface DesignEval {
  /** 위기별: 손대지 않았을 때 / 설계자가 대응했을 때 */
  cells: Array<{ scn: number; statusB: number; statusA: number; monthB: number; monthA: number; cumB: number; cumA: number; acts: ActionId[] }>;
  base: Projection;
  survB: number;
  survA: number;
}

export function evaluateDesign(site: Site, design: Design, seed: number): DesignEval {
  const sc = makeSiteCtx(site);
  const lab = new Lab(sc, curveSeed(seed));
  const st: State = { shop: lab.make(design.layout), ops: design.ops, layoutActs: 0 };
  const cells: DesignEval['cells'] = [];
  let survB = 0;
  let survA = 0;
  for (let s = 0; s < N_SCN; s++) {
    const c = runCell(lab, st, st, s);
    if (c.before.status === 2) survB += 1;
    if (c.after.status === 2) survA += 1;
    cells.push({ scn: s, statusB: c.before.status, statusA: c.after.status, monthB: c.before.collapseMonth, monthA: c.after.collapseMonth, cumB: c.before.cum36, cumA: c.after.cum36, acts: c.acts });
  }
  const base = project(sc, [{ from: 1, shop: st.shop, ops: st.ops, cost: 0 }], null, true);
  return { cells, base, survB, survA };
}

// ───────────────────────── 업종 정찰 ─────────────────────────

export interface ScoutRow {
  biz: BizType;
  n: number;
  survB: number; // 비율
  survA: number;
  aliveA: number;
  medCumA: number;
  medCapex: number;
  medRev: number;
  bestF: number;
  feasible: number; // 예산 안에 드는 설계 비율
}

/** 설계안 30개(유형 5 × 밀도 6)만 뽑아 업종별 생존율을 빠르게 본다 */
export const SCOUT_FAMILIES: number[] = [0, 1, 2, 3, 4].flatMap((a) => [8, 25, 42, 58, 75, 92].map((k) => a * 100 + k));

/** 정찰 결과 조각 — 워커 여러 개가 나눠 돌리고 메인에서 합친다 */
export interface ScoutPart {
  biz: BizType;
  fams: number;
  survB: number; // 셀 수
  survA: number;
  aliveA: number;
  cum: number[];
  rev: number[];
  capex: number[];
  feasible: number; // 설계안 수
  bestF: number;
  bestKey: number;
}

export function scoutPart(site: Site, biz: BizType, seed: number, fams: readonly number[]): ScoutPart {
  const sc = makeSiteCtx({ ...site, biz });
  const ch = newChunk(0, fams.length);
  fams.forEach((f, k) => runFamilyInto(sc, f, seed, ch, k));
  const out: ScoutPart = { biz, fams: fams.length, survB: 0, survA: 0, aliveA: 0, cum: [], rev: [], capex: [], feasible: 0, bestF: fams[0] ?? 0, bestKey: -Infinity };
  fams.forEach((f, k) => {
    let sv = 0;
    let cs = 0;
    for (let s = 0; s < N_SCN; s++) {
      const at = k * N_SCN + s;
      if (ch.u8[at * CU_N + CU.statusB] === 2) out.survB += 1;
      const a = ch.u8[at * CU_N + CU.statusA]!;
      if (a === 2) {
        out.survA += 1;
        sv += 1;
      }
      if (a > 0) out.aliveA += 1;
      out.cum.push(ch.f32[at * CF_N + CF.cumA]!);
      out.rev.push(ch.f32[at * CF_N + CF.revA]!);
      cs += ch.f32[at * CF_N + CF.cumA]!;
    }
    out.capex.push(ch.fam[k * FM_N + FM.capexA]!);
    if (ch.fam[k * FM_N + FM.okB]! > 0) out.feasible += 1;
    const key = sv * 1e6 + cs / N_SCN;
    if (key > out.bestKey) {
      out.bestKey = key;
      out.bestF = f;
    }
  });
  return out;
}

export function mergeScout(parts: readonly ScoutPart[]): ScoutRow {
  const med = (a: number[]): number => {
    a.sort((x, y) => x - y);
    return a.length ? a[Math.floor(a.length / 2)]! : 0;
  };
  let fams = 0, survB = 0, survA = 0, aliveA = 0, feasible = 0;
  let bestF = 0;
  let bestKey = -Infinity;
  const cum: number[] = [];
  const rev: number[] = [];
  const capex: number[] = [];
  for (const p of parts) {
    fams += p.fams;
    survB += p.survB;
    survA += p.survA;
    aliveA += p.aliveA;
    feasible += p.feasible;
    cum.push(...p.cum);
    rev.push(...p.rev);
    capex.push(...p.capex);
    if (p.bestKey > bestKey) {
      bestKey = p.bestKey;
      bestF = p.bestF;
    }
  }
  const n = Math.max(1, fams * N_SCN);
  return {
    biz: parts[0]?.biz ?? 'cafe', n: fams * N_SCN, survB: survB / n, survA: survA / n, aliveA: aliveA / n,
    medCumA: med(cum), medCapex: med(capex), medRev: med(rev), bestF, feasible: feasible / Math.max(1, fams),
  };
}

export function scoutBiz(site: Site, biz: BizType, seed: number): ScoutRow {
  return mergeScout([scoutPart(site, biz, seed, SCOUT_FAMILIES)]);
}

export function scoutAll(site: Site, seed: number): ScoutRow[] {
  return BIZ_ORDER.map((b) => scoutBiz(site, b, seed));
}

/** 정찰 결과에서 추천 업종: 생존율 → 버틴 비율 → 누적 손익 중앙값 */
export function recommendBiz(rows: readonly ScoutRow[]): BizType | null {
  let best: ScoutRow | null = null;
  for (const r of rows) {
    if (!best || r.survA > best.survA + 1e-9 || (Math.abs(r.survA - best.survA) <= 1e-9 && (r.aliveA > best.aliveA + 1e-9 || (Math.abs(r.aliveA - best.aliveA) <= 1e-9 && r.medCumA > best.medCumA)))) best = r;
  }
  return best ? best.biz : null;
}

export function defaultSite(district: District, biz: BizType): Site {
  return { district, biz, areaPy: 15, budget: 20000, aspect: 1.25, ownerDraw: 250, loanRate: 0.055, startMonth: 2 };
}
