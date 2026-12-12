// 재무 엔진 — 상권 수요 × 가게의 처리 능력 → 36개월 손익·현금흐름.
//
// 흐름:  (1) 상권·업종으로 시간대별 잠재 유입을 만든다
//        (2) 배치·인력이 정한 응답 곡선(peak.ts)으로 "실제로 받아낸 손님"을 구한다
//        (3) 매출·원가·인건비·임대료·세금·이자·점주 생활비를 빼 월 순익과 현금을 굴린다
//        (4) 대기·정체·이탈이 평판을 깎고, 평판이 다음 달 수요에 돌아온다
//
// ⚠️ MODEL의 계수는 모두 가정치다. README "가정과 한계" 참고.

import { BIZ, type BizParams, DAYS_WD, DAYS_WE, FIX, LABOR_LOAD, MIN_WAGE, OWNER_DAYS, OWNER_HOURS, PROFILE_SHAPE, SKILL_PREMIUM } from './catalog';
import { buildNav } from './nav';
import { buildCurve, curveAt } from './peak';
import { clamp } from './rng';
import { DAY_CTX, FX_NONE, newFx, shockAt } from './scenarios';
import type { Attack, BizType, Capex, Curve, FlowKind, Funding, Layout, MonthRow, Nav, Ops, Projection, Site, Status, Tier } from './types';

export const HORIZON = 36;
/** 한 시간 중 피크로 몰리는 구간의 비율 */
export const TAU = 0.33;

const NM = 20;
const M_MIN = 0.1;
const M_MAX = 5;
const LOG_STEP = Math.log(M_MAX / M_MIN) / (NM - 1);
const M_LEVELS: number[] = Array.from({ length: NM }, (_, k) => M_MIN * Math.pow(M_MAX / M_MIN, k / (NM - 1)));

/** 응답 곡선을 재는 유입률(명/분) */
export const LAM_LEVELS: Record<FlowKind, { full: number[]; fast: number[] }> = {
  counter: { full: [0.3, 0.6, 0.9, 1.2, 1.6, 2.0, 2.5, 3.2, 4.2], fast: [0.3, 0.9, 1.2, 1.6, 2.5, 4.2] },
  browse: { full: [0.5, 1, 1.5, 2.2, 3, 4, 5.5, 7.5, 10], fast: [0.5, 1.5, 2.2, 3, 5.5, 10] },
  table: { full: [0.04, 0.08, 0.12, 0.17, 0.23, 0.3, 0.4, 0.55, 0.8], fast: [0.04, 0.12, 0.17, 0.23, 0.4, 0.8] },
};

export const CAUSES = ['—', '매출 부족', '인건비 과다', '임대료 부담', '원가 부담', '동선 정체·대기 이탈', '좌석 부족', '초기 투자 과다', '평판 하락', '금융 비용'] as const;

/** 모델 계수(가정). 보정은 tests/calibrate.report.ts 로 확인한다. */
export const MODEL = {
  compExp: 0.5, // 경쟁 밀도 → 유입 감소 지수
  priceElasticity: 0.45,
  interiorLift: 0.06,
  awareGap: 0.38, // 개업 직후 인지도 부족분
  awareTau: 4,
  openBump: 0.1, // 오픈 효과
  openTau: 1.2,
  rep0: 0.96,
  repAlpha: 0.22,
  cardFee: 0.015,
  miscPct: 0.06, // 소모품·마케팅·수선
  miscFixed: 90, // 통신·보험·세무·렌탈 등(월, 만원)
  incomeTax: 0.08, // 종합소득세·점주 4대보험(영업이익 대비)
  ingredientRep: 0.16,
  interiorRep: 0.02,
  valueRep: 0.06,
  crampFree: 1.4, // 좌석당 여유 바닥(㎡)이 이보다 좁으면 답답하다
  crampMax: 0.1,
  deliveryFee: 0.36,
  deliveryTicket: 1.5,
  deliveryFixed: 30,
  vat: 10 / 110,
  loanMonths: 60,
  loanCapRatio: 1.0,
  loanCapAbs: 10000,
  cushionMonths: 3,
  restorePerPy: 25, // 폐업 시 원상복구(만원/평)
  kioskCost: 350,
  demandScale: { cafe: 1, bakery: 1, popup: 1, wine: 1 } as Record<BizType, number>,
};

const WAGE = (MIN_WAGE * SKILL_PREMIUM * LABOR_LOAD) / 10000; // 만원/시간
const OWNER_MONTH = OWNER_HOURS * OWNER_DAYS;
const DAYS = DAYS_WD + DAYS_WE;

const AWARE: number[] = Array.from({ length: HORIZON + 2 }, (_, t) =>
  t === 0 ? 0 : 1 - MODEL.awareGap * Math.exp(-(t - 1) / MODEL.awareTau) + MODEL.openBump * Math.exp(-(t - 1) / MODEL.openTau),
);

// ───────────────────────── 상권 컨텍스트 ─────────────────────────

export interface SiteCtx {
  site: Site;
  bp: BizParams;
  /** 시간대별 잠재 유입(명/시) — 평일 / 주말, 수요 배수 m = 1 기준 */
  base: [Float64Array, Float64Array];
  rho: number;
  dine: number;
  rent: number;
  utilMonth: number;
  compF: number;
  wInt: number;
  meanParty: number;
  fixedMonthly: number;
  /** 월별 상권 성장 배수, 시즌 교체 사이 신선도 배수 */
  trend: Float64Array;
  novel: Float64Array;
}

export function makeSiteCtx(site: Site): SiteCtx {
  const bp = BIZ[site.biz];
  const d = site.district;
  const shape = PROFILE_SHAPE[d.profile];
  const compF = Math.pow(1 + d.comp[site.biz] / bp.compRef, -MODEL.compExp);
  const k = bp.kappa * d.fit[site.biz] * compF * MODEL.demandScale[site.biz];
  const wd = new Float64Array(24);
  const we = new Float64Array(24);
  for (let h = 0; h < 24; h++) {
    wd[h] = d.footWeekday * shape.wd[h]! * k * bp.affinity[h]!;
    we[h] = d.footWeekend * shape.we[h]! * k * bp.affinity[h]!;
  }
  let meanParty = 0;
  bp.flowP.party.forEach((p, i) => (meanParty += p * (i + 1)));
  const rent = site.areaPy * d.rentPerPy * bp.rentMult;
  const utilMonth = bp.utilBase + bp.utilPerPy * site.areaPy;
  return {
    site,
    bp,
    base: [wd, we],
    rho: clamp(1 + (bp.peakiness - 1) * shape.peak, 1, 2.4),
    dine: bp.flow === 'table' ? 1 : bp.dineIn > 0 ? clamp(bp.dineIn + d.dineBias, 0.05, 0.9) : 0,
    rent,
    utilMonth,
    compF,
    wInt: d.wInterior * bp.wInterior,
    meanParty,
    fixedMonthly: rent + utilMonth + site.ownerDraw + MODEL.miscFixed,
    trend: Float64Array.from({ length: HORIZON + 1 }, (_, t) => Math.pow(1 + d.trend, t / 12)),
    novel: Float64Array.from({ length: Math.max(1, bp.refreshEvery) }, (_, k) => Math.pow(1 - bp.novelty, k)),
  };
}

/** 가격·인테리어가 만드는 수요 배수 */
export function attractOf(sc: SiteCtx, ops: Ops): number {
  const price = Math.exp(-MODEL.priceElasticity * sc.site.district.priceSens * (ops.price - 1));
  const interior = 1 + MODEL.interiorLift * sc.wInt * (ops.interior - 1);
  return price * interior;
}

/** 평판이 수렴하는 기준(대기·정체가 없을 때) */
export function repBase(sc: SiteCtx, ops: Ops): number {
  const q = 1 + MODEL.ingredientRep * (ops.ingredient - 1) + MODEL.interiorRep * sc.wInt * (ops.interior - 1);
  // 가격대가 재료 수준보다 앞서 가면 "값어치를 못 한다"는 평이 붙는다
  const value = ops.price - 1 - 0.5 * (ops.ingredient - 1);
  return q - MODEL.valueRep * sc.site.district.priceSens * value;
}

/** 표준 피크 유입(명/분): 가장 붐비는 시간대의 피크 구간 */
export function standardPeak(sc: SiteCtx, ops: Ops): { lambda: number; hour: number; weekend: boolean } {
  const [open, close] = sc.bp.hoursOpt[ops.hours]!;
  let best = 0;
  let hour = open;
  let weekend = false;
  for (let d = 0; d < 2; d++) {
    for (let h = open; h < close; h++) {
      const v = sc.base[d]![h % 24]!;
      if (v > best) {
        best = v;
        hour = h % 24;
        weekend = d === 1;
      }
    }
  }
  return { lambda: (best / 60) * sc.rho * attractOf(sc, ops) * repBase(sc, ops), hour, weekend };
}

// ───────────────────────── 가게(배치 한 벌)의 처리 능력 ─────────────────────────

export interface DayTable {
  pax: Float32Array; // [d * NM + k] 하루 이용객
  seatLoss: Float32Array;
  xwait: Float32Array; // 평소보다 더 기다린 시간(s), 이용객 가중
  hold: Float32Array;
  /** 열(요일 d × 수요 수준 k)을 계산했는지. 실제로 쓰이는 수요 수준만 그때그때 채운다 */
  ok: Uint8Array;
  ideal1: [number, number]; // m = 1에서 막힘이 없을 때의 하루 이용객
  laborMonth: number; // 월 인력시간(명·시)
  open: number;
  src: DaySrc;
}

/** 열을 채울 때 쓰는 재료 */
interface DaySrc {
  rates: [Float64Array, Float64Array]; // 시간대별 잠재 유입(명/시)
  peak: [Uint8Array, Uint8Array]; // 피크 인력이 서는 시간대
  cP: Curve;
  cO: Curve;
  rho: number;
  off: number;
  dineShare: number;
  dwell: number;
  seatServers: number;
  scale: number;
  g: number;
  keep: number; // 좌석이 없어도 돌아서지 않는 비율의 여집합(1 − fallback)
}

const C3 = new Float64Array(3);

/** 요일 d, 수요 수준 k의 하루를 계산해 표에 적는다 */
function fillDayCol(tab: DayTable, d: number, k: number): void {
  const { cP, cO, rho, off, dineShare, dwell, seatServers, scale, g, keep } = tab.src;
  const rates = tab.src.rates[d]!;
  const peak = tab.src.peak[d]!;
  const nH = rates.length;
  const m = M_LEVELS[k]!;
  const c3 = C3;
  let pax = 0;
  let seatLoss = 0;
  let xw = 0;
  let hd = 0;
  for (let i = 0; i < nH; i++) {
    const lam = (m * rates[i]!) / 60;
    if (lam <= 0) continue;
    const cv = peak[i] ? cP : cO;
    let lam2 = lam;
    if (dineShare > 0) {
      const blocked = erlangB(seatServers, (lam * dineShare * dwell) / g);
      const sl = lam * dineShare * blocked * keep;
      lam2 = lam - sl;
      seatLoss += 60 * sl;
    }
    const w0 = cv.wait[0] ?? 0;
    curveAt(cv, (lam2 * rho) / scale, c3);
    const s1 = TAU * c3[0]! * scale;
    const w1 = c3[1]!;
    const h1 = c3[2]!;
    curveAt(cv, (lam2 * off) / scale, c3);
    const s2 = (1 - TAU) * c3[0]! * scale;
    pax += 60 * (s1 + s2);
    xw += 60 * (s1 * Math.max(0, w1 - w0) + s2 * Math.max(0, c3[1]! - w0));
    hd += 60 * (s1 * h1 + s2 * c3[2]!);
  }
  const at = d * NM + k;
  tab.pax[at] = pax;
  tab.seatLoss[at] = seatLoss;
  tab.xwait[at] = pax > 0 ? xw / pax : 0;
  tab.hold[at] = pax > 0 ? hd / pax : 0;
  tab.ok[at] = 1;
}

/** 격자 위치 x를 읽는 데 필요한 열이 채워져 있게 한다 (o = d × NM) */
function need(tab: DayTable, d: number, x: number): void {
  const ok = tab.ok;
  const o = d * NM;
  if (x <= 0) {
    if (!ok[o]) fillDayCol(tab, d, 0);
    return;
  }
  if (x >= NM - 1) {
    if (!ok[o + NM - 1]) fillDayCol(tab, d, NM - 1);
    return;
  }
  const i = x | 0;
  if (!ok[o + i]) fillDayCol(tab, d, i);
  if (!ok[o + i + 1]) fillDayCol(tab, d, i + 1);
}

function erlangB(c: number, a: number): number {
  if (a <= 0) return 0;
  if (c <= 0) return 1;
  const n = Math.floor(c);
  let b = 1;
  for (let k = 1; k <= n; k++) b = (a * b) / (k + a * b);
  const frac = c - n;
  if (frac < 1e-9) return b;
  const b1 = (a * b) / (n + 1 + a * b);
  return b + (b1 - b) * frac;
}

export function unitsOf(layout: Layout, bp: BizParams): number {
  let n = 0;
  for (const f of layout.fixtures) n += bp.flow === 'browse' ? (FIX[f.kind].role === 'display' ? 1 : 0) : FIX[f.kind].seats;
  return n;
}

export class Shop {
  readonly nav: Nav;
  readonly units: number;
  readonly kiosks: number;
  /** 좌석이 빽빽해 생기는 평판 감점 */
  readonly cramp: number;
  private curves = new Map<number, Curve>();
  private days = new Map<number, DayTable>();
  private fund: Array<Funding | undefined> = [undefined, undefined, undefined];

  constructor(
    readonly sc: SiteCtx,
    readonly layout: Layout,
    readonly seed: number,
    readonly fast = false,
    nav?: Nav,
  ) {
    this.nav = nav ?? buildNav(layout, sc.bp);
    this.units = unitsOf(layout, sc.bp);
    let k = 0;
    for (const f of layout.fixtures) if (f.kind === 'kiosk') k += 1;
    this.kiosks = k;
    const seats = this.nav.m.seats;
    const perSeat = seats > 0 ? this.nav.m.freeArea / seats : 99;
    this.cramp = sc.bp.flow === 'browse' ? 0 : MODEL.crampMax * sc.bp.wInterior * clamp((MODEL.crampFree - perSeat) / 0.5, 0, 1);
  }

  curve(staff: number): Curve {
    const s = clamp(Math.round(staff), 1, 6);
    let c = this.curves.get(s);
    if (!c) {
      const lv = LAM_LEVELS[this.sc.bp.flow][this.fast ? 'fast' : 'full'];
      c = buildCurve(this.nav, this.sc.bp, s, lv, this.fast ? 1 : 2, this.seed, this.sc.dine);
      this.curves.set(s, c);
    }
    return c;
  }

  day(staff: number, hours: number, ctx: number): DayTable {
    const s = staff < 1 ? 1 : staff > 6 ? 6 : staff;
    const key = s * 100 + hours * 10 + ctx;
    let t = this.days.get(key);
    if (!t) {
      t = this.buildDay(s, hours, ctx);
      this.days.set(key, t);
    }
    return t;
  }

  get curveCount(): number {
    return this.curves.size;
  }

  /** 이 배치로 개업할 때의 투자·자금 계획(인테리어 등급별로 한 번만 계산) */
  funding(interior: Tier): Funding {
    let f = this.fund[interior];
    if (!f) {
      f = fundingFor(this.sc, this.units, this.kiosks, interior);
      this.fund[interior] = f;
    }
    return f;
  }

  private buildDay(staff: number, hoursOpt: number, ctxId: number): DayTable {
    const sc = this.sc;
    const bp = sc.bp;
    const ctx = DAY_CTX[ctxId] ?? DAY_CTX[0]!;
    const [open, close] = bp.hoursOpt[hoursOpt]!;
    const offStaff = Math.max(1, staff - 1);
    const cP = this.curve(staff);
    const cO = offStaff === staff ? cP : this.curve(offStaff);
    const rho = clamp(sc.rho * ctx.peakMult, 1, 2.6);
    const off = (1 - TAU * rho) / (1 - TAU);
    const conv0 = cP.lam.length > 0 && cP.lam[0]! > 0 ? cP.served[0]! / cP.lam[0]! : 0;
    const nH = close - open;
    const dineShare = bp.flow === 'counter' && bp.dwellMin > 0 ? clamp(sc.dine + ctx.dineShift, 0.03, 0.95) : 0;
    const tab: DayTable = {
      pax: new Float32Array(2 * NM),
      seatLoss: new Float32Array(2 * NM),
      xwait: new Float32Array(2 * NM),
      hold: new Float32Array(2 * NM),
      ok: new Uint8Array(2 * NM),
      ideal1: [0, 0],
      laborMonth: 0,
      open: nH,
      src: {
        rates: [new Float64Array(nH), new Float64Array(nH)],
        peak: [new Uint8Array(nH), new Uint8Array(nH)],
        cP,
        cO,
        rho,
        off,
        dineShare,
        dwell: bp.dwellMin * ctx.dwellMult,
        seatServers: (this.nav.m.seatsEff * ctx.seatMult) / sc.meanParty,
        scale: bp.flow === 'table' ? ctx.seatMult / ctx.dwellMult : 1,
        g: sc.meanParty,
        keep: 1 - bp.fallback,
      },
    };
    const labor: [number, number] = [0, 0];

    for (let d = 0; d < 2; d++) {
      const b = sc.base[d]!;
      const rates = tab.src.rates[d]!;
      const peak = tab.src.peak[d]!;
      let mx = 0;
      let sum = 0;
      for (let i = 0; i < nH; i++) {
        rates[i] = b[(open + i) % 24]!;
        sum += rates[i]!;
        if (rates[i]! > mx) mx = rates[i]!;
      }
      // 피크 시간대(최대 5시간)에만 인원을 다 세운다
      const order = Array.from({ length: nH }, (_, i) => i).sort((x, y) => rates[y]! - rates[x]! || x - y);
      let nPeak = 0;
      for (const i of order) {
        if (nPeak >= 5 || rates[i]! < 0.72 * mx) break;
        peak[i] = 1;
        nPeak += 1;
      }
      labor[d] = nPeak * staff + (nH - nPeak) * offStaff + 1 + bp.extraStaffHours;
      tab.ideal1[d] = conv0 * sum;
    }
    tab.laborMonth = labor[0] * DAYS_WD + labor[1] * DAYS_WE;
    return tab;
  }
}

/** 수요 배수 m의 격자 위치(실수 인덱스) */
function mIndex(m: number): number {
  return m <= M_MIN ? 0 : Math.log(m / M_MIN) / LOG_STEP;
}

/** 격자 위치 x에서의 값. extensive = true면 m이 격자 아래일 때 비례 축소 */
function look(arr: Float32Array, o: number, x: number, m: number, extensive: boolean): number {
  if (x <= 0) return extensive ? (arr[o]! * m) / M_MIN : arr[o]!;
  if (x >= NM - 1) return arr[o + NM - 1]!;
  const i = x | 0;
  return arr[o + i]! + (arr[o + i + 1]! - arr[o + i]!) * (x - i);
}

// ───────────────────────── 투자·자금 ─────────────────────────

export function capexFor(sc: SiteCtx, units: number, kiosks: number, interior: Tier): Capex {
  const { site, bp } = sc;
  const deposit = bp.depositMonths * sc.rent;
  const premium = site.areaPy * site.district.premiumPerPy * bp.premiumMult;
  const interiorCost = site.areaPy * bp.interiorPerPy[interior];
  const equip = bp.equip + kiosks * MODEL.kioskCost;
  const furniture = units * bp.furniturePerSeat;
  const opening = 300 + 20 * site.areaPy;
  const total = deposit + premium + interiorCost + equip + furniture + opening;
  return { deposit, premium, interior: interiorCost, equip, furniture, opening, total, sunk: total - deposit };
}

export function fundingFor(sc: SiteCtx, units: number, kiosks: number, interior: Tier): Funding {
  const capex = capexFor(sc, units, kiosks, interior);
  const need = capex.total + MODEL.cushionMonths * sc.fixedMonthly - sc.site.budget;
  const cap = Math.min(sc.site.budget * MODEL.loanCapRatio, MODEL.loanCapAbs);
  const loan = clamp(need, 0, cap);
  const reserve = sc.site.budget + loan - capex.total;
  return { capex, loan, reserve, feasible: reserve >= 0 };
}

// ───────────────────────── 36개월 투영 ─────────────────────────

/** from월부터 적용되는 가게 상태. cost는 전환 비용(만원). */
export interface Phase {
  from: number;
  shop: Shop;
  ops: Ops;
  cost: number;
  /** 전환 순간의 평판 충격(가격 인상에 대한 단골 반발 등) */
  rep?: number;
}

const FX = newFx();
// 월 루프에서 쓰는 값은 모듈 지역 상수로 잡아 둔다(가져온 바인딩을 매번 거치지 않도록)
const D_WD = DAYS_WD;
const D_WE = DAYS_WE;
const NO_FX = FX_NONE;
const shock = shockAt;
const cl = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const LAST12 = new Float64Array(12);
const BURDEN = new Float64Array(10);

export function scoreOf(status: Status, collapseMonth: number, cum36: number): number {
  if (status === 0) return -100000 + 1000 * collapseMonth;
  return cum36 - (status === 1 ? 3000 : 0);
}

export function project(sc: SiteCtx, phases: readonly Phase[], atk: Attack | null, detail = false): Projection {
  const { site, bp } = sc;
  const d = site.district;
  let pi = 0;
  let ph = phases[0]!;
  const funding = ph.shop.funding(ph.ops.interior);
  const rows: MonthRow[] | undefined = detail ? [] : undefined;
  if (!funding.feasible || !ph.shop.nav.ok) {
    return { status: 0, collapseMonth: 1, cum36: 0, minCash: funding.reserve, avgNet12: 0, bep: 0, score: scoreOf(0, 1, 0), cause: 7, avgRev: 0, funding, rows };
  }

  let cash = funding.reserve;
  let loanBal = funding.loan;
  const principalStep = funding.loan / MODEL.loanMonths;
  let cum = -funding.capex.sunk;
  let R = MODEL.rep0;
  let minCash = cash;
  let bep = 0;
  let collapse = 0;
  const last = LAST12;
  let nLast = 0;
  let aRev = 0;
  let aLabor = 0;
  let aRent = 0;
  let aCogs = 0;
  let aDebt = 0;
  let aIdeal = 0;
  let aFlow = 0;
  let aSeat = 0;
  let minR = R;
  let months = 0;

  let ops = ph.ops;
  let shop = ph.shop;
  let attract = attractOf(sc, ops);
  let rBase = repBase(sc, ops) - shop.cramp;
  const flow = bp.flow;
  const costRest = 1 - bp.costMix.main - bp.costMix.sub;

  for (let t = 1; t <= HORIZON; t++) {
    let oneTime = 0;
    while (pi + 1 < phases.length && phases[pi + 1]!.from <= t) {
      pi += 1;
      ph = phases[pi]!;
      ops = ph.ops;
      shop = ph.shop;
      oneTime += ph.cost;
      if (ph.rep) R = cl(R + ph.rep, 0.45, 1.3);
      attract = attractOf(sc, ops);
      rBase = repBase(sc, ops) - shop.cramp;
    }
    const fx = atk !== null && atk.scn !== 0 && t >= atk.onset ? shock(atk.scn, atk.onset, atk.intensity, t, ops, FX) : NO_FX;
    const cal = (site.startMonth + t - 1) % 12;
    let m = attract * R * AWARE[t]! * bp.season[cal]! * sc.trend[t]! * fx.demand;
    if (bp.refreshEvery > 0) {
      const k = (t - 1) % bp.refreshEvery;
      m *= sc.novel[k]!;
      if (k === 0 && t > 1) oneTime += bp.refreshPct * funding.capex.interior;
    }
    const staffEff = Math.max(1, ops.staff + fx.staffDelta);
    const tab = shop.day(staffEff, ops.hours, fx.ctx);
    const mWd = m * fx.weekday;
    const mWe = m * fx.weekend;
    const xWd = mIndex(mWd);
    const xWe = mIndex(mWe);
    need(tab, 0, xWd);
    need(tab, 1, xWe);
    const paxWd = look(tab.pax, 0, xWd, mWd, true);
    const paxWe = look(tab.pax, NM, xWe, mWe, true);
    const pax = D_WD * paxWd + D_WE * paxWe;
    const ideal = D_WD * tab.ideal1[0] * mWd + D_WE * tab.ideal1[1] * mWe;
    let seatLoss = D_WD * look(tab.seatLoss, 0, xWd, mWd, true) + D_WE * look(tab.seatLoss, NM, xWe, mWe, true);
    let flowLoss = Math.max(0, ideal - pax - seatLoss);
    if (flow === 'table') {
      seatLoss = flowLoss;
      flowLoss = 0;
    }
    const xwait = pax > 0 ? (D_WD * paxWd * look(tab.xwait, 0, xWd, mWd, false) + D_WE * paxWe * look(tab.xwait, NM, xWe, mWe, false)) / pax : 0;
    const hold = pax > 0 ? (D_WD * paxWd * look(tab.hold, 0, xWd, mWd, false) + D_WE * paxWe * look(tab.hold, NM, xWe, mWe, false)) / pax : 0;

    const ticket = bp.ticket[ops.price] * fx.ticket;
    const costF = bp.costMix.main * fx.costMain + bp.costMix.sub * fx.costSub + costRest;
    const unitCost = bp.cogs[ops.ingredient] * costF;
    const storeRev = (pax * ticket) / 1e4;
    let delRev = 0;
    let delCogs = 0;
    if (ops.delivery && bp.deliveryBase > 0) {
      const orders = bp.deliveryBase * d.residents * (0.5 + 0.5 * R) * fx.delivery * AWARE[t]! * DAYS;
      delRev = (orders * ticket * MODEL.deliveryTicket) / 1e4;
      delCogs = (orders * unitCost * MODEL.deliveryTicket) / 1e4;
    }
    const revenue = storeRev + delRev;
    const cogs = (pax * unitCost) / 1e4 + delCogs + bp.wastePct * revenue;
    const labor = Math.max(0, tab.laborMonth - OWNER_MONTH) * WAGE * fx.wage;
    const rent = sc.rent * fx.rent;
    const util = sc.utilMonth * (tab.open / 12) * fx.util;
    const fees = MODEL.cardFee * storeRev + MODEL.deliveryFee * delRev + MODEL.miscPct * revenue + MODEL.miscFixed + (ops.delivery ? MODEL.deliveryFixed : 0);
    const interest = (loanBal * (site.loanRate + fx.rateAdd)) / 12;
    const vatOnly = Math.max(0, (revenue - cogs - rent - util) * MODEL.vat);
    const vat = vatOnly + MODEL.incomeTax * Math.max(0, revenue - cogs - labor - rent - util - fees - vatOnly - interest);
    const principal = Math.min(loanBal, principalStep);
    loanBal -= principal;
    oneTime += fx.oneTime;
    const net = revenue - cogs - labor - rent - util - fees - vat - interest - site.ownerDraw - oneTime;
    cash += net - principal;
    cum += net;
    if (cash < minCash) minCash = cash;
    last[nLast % 12] = net;
    nLast += 1;
    months += 1;
    aRev += revenue;
    aLabor += labor;
    aRent += rent;
    aCogs += cogs;
    aDebt += interest + principal;
    aIdeal += ideal;
    aFlow += flowLoss;
    aSeat += seatLoss;

    if (rows) {
      rows.push({
        t, pax, pot: ideal, flowLoss, seatLoss, wait: xwait, revenue, delivery: delRev, cogs, labor, rent, util, fees, vat, interest,
        owner: site.ownerDraw, oneTime, net, cash, cum, rep: R, shock: atk !== null && atk.scn !== 0 && t >= atk.onset,
      });
    }

    if (cash < 0) {
      collapse = t;
      cum -= site.areaPy * MODEL.restorePerPy;
      break;
    }
    if (bep === 0 && cum >= 0) bep = t;

    const lossShare = ideal > 0 ? flowLoss / ideal : 0;
    const seatShare = ideal > 0 ? seatLoss / ideal : 0;
    const target = cl(
      rBase - 0.14 * cl(xwait / 240, 0, 1) - Math.min(0.08, 0.01 * hold) - Math.min(0.1, 0.25 * lossShare) - Math.min(0.05, 0.1 * seatShare),
      0.55,
      1.3,
    );
    R = cl(R + MODEL.repAlpha * (target - R) + fx.repHit, 0.45, 1.3);
    if (R < minR) minR = R;
  }

  let avg = 0;
  const n12 = Math.min(12, nLast);
  for (let i = 0; i < n12; i++) avg += last[i]!;
  avg = n12 > 0 ? avg / n12 : 0;
  const status: Status = collapse > 0 ? 0 : avg < 0 || cash < 0.5 * sc.fixedMonthly ? 1 : 2;

  // 가장 큰 부담 요인
  const rev = Math.max(1, aRev);
  const idealAll = Math.max(1, aIdeal);
  const cogsBase = bp.cogs[phases[0]!.ops.ingredient] / bp.ticket[phases[0]!.ops.price] + bp.wastePct;
  const burden = BURDEN;
  burden[0] = 0;
  burden[1] = 0.25;
  burden[2] = (aLabor / rev - 0.26) / 0.26;
  burden[3] = (aRent / rev - 0.15) / 0.15;
  burden[4] = (aCogs / rev - cogsBase - 0.04) / cogsBase;
  burden[5] = ((aFlow / idealAll - 0.04) / 0.04) * 0.5;
  burden[6] = ((aSeat / idealAll - 0.06) / 0.06) * 0.5;
  burden[7] = funding.reserve < 2 * sc.fixedMonthly ? 1.2 : funding.loan > 0.4 * funding.capex.total ? 0.6 : 0;
  burden[8] = ((0.9 - minR) / 0.1) * 0.8;
  burden[9] = ((aDebt / rev - 0.05) / 0.05) * 0.6;
  let cause = 1;
  for (let i = 2; i < burden.length; i++) if (burden[i]! > burden[cause]!) cause = i;

  return {
    status,
    collapseMonth: collapse,
    cum36: cum,
    minCash,
    avgNet12: avg,
    bep,
    score: scoreOf(status, collapse, cum),
    cause,
    avgRev: months > 0 ? aRev / months : 0,
    funding,
    rows,
  };
}
