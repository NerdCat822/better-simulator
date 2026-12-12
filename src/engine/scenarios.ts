// 위기 상황 20개(파산 에이전트의 무기)와, 3D 화면에서 숫자 키로 바꿔 보는 피크 상황 6개.
// 강도 I(1.0 → 1.15 → 1.3)는 라운드가 올라갈수록 파산 에이전트가 키운다.

import type { BizParams } from './catalog';
import type { Ops, Scenario, ShockFx } from './types';

const S = (idx: number, id: string, name: string, short: string, group: Scenario['group'], desc: string, onsets: number[]): Scenario => ({
  idx, id, code: `SCN-${String(idx + 1).padStart(2, '0')}`, name, short, group, desc, onsets,
});

export const SCENARIOS: Scenario[] = [
  S(0, 'base', '표준 운영', '표준', '기준', '충격 없이 36개월을 운영하는 기준 시나리오.', [3]),
  S(1, 'rush', '주말 러시 고착', '러시', '수요', '주말 유입이 35% 늘고 피크가 더 뾰족해진다. 처리 용량이 모자라면 줄이 무너진다.', [2, 4, 8, 14]),
  S(2, 'rain', '폭우·긴 장마', '폭우', '날씨', '2~3개월간 유동인구가 38% 줄고 매장 체류가 길어진다.', [3, 6, 12, 18, 24]),
  S(3, 'heat', '폭염·한파', '혹서기', '날씨', '3개월간 유동 -18%, 냉난방비 +35%, 체류 시간 +25%.', [4, 10, 16, 22]),
  S(4, 'main', '주원료 급등', '주원료', '원가', '주원료 가격이 45% 오르고 돌아오지 않는다.', [3, 6, 12, 18, 24]),
  S(5, 'sub', '부원료 급등', '부원료', '원가', '부원료 +30%, 주원료 +8%가 고착된다.', [3, 6, 12, 18, 24]),
  S(6, 'comp', '경쟁 가게 입점', '경쟁점', '경쟁', '같은 골목에 비슷한 가게가 들어와 유입이 16% 줄어든다.', [3, 6, 9, 15, 24]),
  S(7, 'franchise', '대형 프랜차이즈 입점', '프랜차이즈', '경쟁', '대형 브랜드가 들어온다. 인테리어·재료로 차별화한 가게일수록 덜 흔들린다.', [4, 8, 14, 22]),
  S(8, 'lowprice', '저가 브랜드 가격 공세', '저가 공세', '경쟁', '저가 브랜드가 옆에 생긴다. 가성비 포지션일수록 타격이 크다.', [3, 6, 12, 18]),
  S(9, 'rent', '임대료·관리비 인상', '임대료', '비용', '재계약 시점에 임대료와 관리비가 10% 오른다.', [13, 25]),
  S(10, 'wage', '인건비 급등', '인건비', '비용', '시급과 부대비용이 9% 오른다.', [3, 7, 13, 25]),
  S(11, 'quit', '핵심 직원 이탈', '직원 이탈', '운영', '피크 인력이 3개월간 1명 빠지고 채용·교육비가 든다.', [3, 6, 10, 16, 24]),
  S(12, 'decline', '상권 침체', '상권 침체', '수요', '1년에 걸쳐 유동이 25% 빠지고 임대료는 오히려 5% 오른다.', [6, 12, 18]),
  S(13, 'construct', '가게 앞 공사·통제', '공사', '수요', '4개월간 가게 앞 통행이 42% 줄어든다.', [3, 9, 15, 21, 27]),
  S(14, 'review', '악성 리뷰 확산', '리뷰', '평판', '평판이 한 번에 크게 꺾이고 회복까지 시간이 걸린다.', [2, 5, 9, 14, 20]),
  S(15, 'viral', 'SNS 바이럴 폭주', '바이럴', '수요', '2개월간 유입이 2.1배. 감당하지 못하면 그 뒤 평판이 무너진다.', [2, 4, 8, 14]),
  S(16, 'rate', '금리 급등·소비 위축', '금리', '금융', '대출 금리 +2.5%p, 객단가 -4%, 유입 -5%.', [3, 6, 12, 18]),
  S(17, 'utility', '전기·가스요금 인상', '공과금', '비용', '공과금이 40% 오른다.', [3, 6, 12, 18, 24]),
  S(18, 'restrict', '감염병·영업 제한', '영업 제한', '규제', '4개월간 좌석 절반만 운영, 유동 -30%.', [4, 8, 14, 20, 26]),
  S(19, 'compound', '복합 위기', '복합', '복합', '장마에 주원료 급등과 경쟁점 입점이 한꺼번에 겹친다.', [4, 8, 14, 20]),
];

export const N_SCN = SCENARIOS.length;
export const INTENSITY = [1.0, 1.15, 1.3] as const;

export interface DayCtx {
  seatMult: number;
  dwellMult: number;
  dineShift: number;
  peakMult: number;
}

/** 하루의 흐름을 바꾸는 컨텍스트 (id는 ShockFx.ctx) */
export const DAY_CTX: DayCtx[] = [
  { seatMult: 1, dwellMult: 1, dineShift: 0, peakMult: 1 },
  { seatMult: 1, dwellMult: 1, dineShift: 0, peakMult: 1.25 },
  { seatMult: 1, dwellMult: 1.25, dineShift: 0.05, peakMult: 1 },
  { seatMult: 0.5, dwellMult: 1, dineShift: -0.2, peakMult: 1 },
  { seatMult: 1, dwellMult: 1.15, dineShift: 0.12, peakMult: 0.9 },
];

const mul = (base: number, I: number): number => 1 + (base - 1) * I;

const FX0: ShockFx = {
  demand: 1, weekday: 1, weekend: 1, costMain: 1, costSub: 1, rent: 1, wage: 1, util: 1, ticket: 1,
  rateAdd: 0, staffDelta: 0, ctx: 0, repHit: 0, oneTime: 0, delivery: 1,
};

/** t월(1..36)에 걸리는 충격. repHit·oneTime은 발생 월에만 값이 있다. */
export function shockAt(scn: number, onset: number, I: number, t: number, ops: Ops, out: ShockFx): ShockFx {
  out.demand = 1;
  out.weekday = 1;
  out.weekend = 1;
  out.costMain = 1;
  out.costSub = 1;
  out.rent = 1;
  out.wage = 1;
  out.util = 1;
  out.ticket = 1;
  out.rateAdd = 0;
  out.staffDelta = 0;
  out.ctx = 0;
  out.repHit = 0;
  out.oneTime = 0;
  out.delivery = 1;
  if (scn === 0 || t < onset) return out;
  const k = t - onset; // 발생 후 경과 월
  const first = k === 0;
  switch (scn) {
    case 1:
      out.weekend = mul(1.35, I);
      out.ctx = 1;
      break;
    case 2:
      if (k < Math.round(2.5 * I)) {
        out.demand = mul(0.62, I);
        out.ctx = 4;
        out.delivery = 1.4;
      }
      break;
    case 3:
      if (k < 3) {
        out.demand = mul(0.82, I);
        out.util = mul(1.35, I);
        out.ctx = 2;
      }
      break;
    case 4:
      out.costMain = mul(1.45, I);
      break;
    case 5:
      out.costSub = mul(1.3, I);
      out.costMain = mul(1.08, I);
      break;
    case 6:
      out.demand = mul(0.84, I);
      break;
    case 7:
      out.demand = mul([0.72, 0.75, 0.82][ops.interior]! + (ops.ingredient === 2 ? 0.03 : 0), I);
      break;
    case 8:
      out.demand = mul([0.68, 0.8, 0.93][ops.price]!, I);
      break;
    case 9:
      out.rent = mul(1.1, I);
      break;
    case 10:
      out.wage = mul(1.09, I);
      break;
    case 11:
      if (k < Math.round(3 * I)) {
        if (ops.staff > 1) out.staffDelta = -1;
        else out.demand = mul(0.85, I); // 1인 매장: 점주 공백으로 일부 휴업
      }
      if (first) {
        out.oneTime = 120 * I;
        out.repHit = -0.03;
      }
      break;
    case 12:
      out.demand = 1 - 0.25 * I * Math.min(1, (k + 1) / 12);
      if (k >= 6) out.rent = 1.05;
      break;
    case 13:
      if (k < Math.round(4 * I)) out.demand = mul(0.58, I);
      break;
    case 14:
      if (first) out.repHit = -0.22 * I;
      if (k < 2) out.demand = 0.9;
      break;
    case 15:
      if (k < 2) {
        out.demand = mul(2.1, I);
        out.ctx = 1;
      } else if (k < 6) {
        out.demand = 1 + (mul(1.25, I) - 1) * (1 - (k - 2) / 4);
      }
      break;
    case 16:
      out.rateAdd = 0.025 * I;
      out.ticket = mul(0.96, I);
      out.demand = mul(0.95, I);
      break;
    case 17:
      out.util = mul(1.4, I);
      break;
    case 18:
      if (k < Math.round(4 * I)) {
        out.demand = mul(0.7, I);
        out.ctx = 3;
        out.delivery = 1.6;
      }
      break;
    case 19:
      out.costMain = mul(1.3, I);
      out.demand = mul(0.9, I);
      if (k < 2) {
        out.demand *= mul(0.7, I);
        out.ctx = 4;
        out.delivery = 1.4;
      }
      break;
    default:
      break;
  }
  return out;
}

export function newFx(): ShockFx {
  return { ...FX0 };
}

/** 충격이 없는 달 (읽기 전용으로 쓴다) */
export const FX_NONE: Readonly<ShockFx> = Object.freeze({ ...FX0 });

/** 업종에 맞춘 위기 이름 (주원료 → 원두 등) */
export function scenarioName(s: Scenario, bp: BizParams): string {
  if (s.id === 'main') return `${bp.costNames.main} 급등`;
  if (s.id === 'sub') return `${bp.costNames.sub} 급등`;
  return s.name;
}

// ───────────────────────── 피크 상황(숫자 키 1~6) ─────────────────────────

export interface Regime {
  key: number;
  code: string;
  name: string;
  lamMult: number;
  staffDelta: number;
  dineShift: number;
  tolBoost: number;
  outside: number | null; // null이면 업종 기본값
  note: string;
}

export const REGIMES: Regime[] = [
  { key: 1, code: 'SCN-01', name: '표준 피크', lamMult: 1, staffDelta: 0, dineShift: 0, tolBoost: 0, outside: null, note: '평소 가장 붐비는 시간대' },
  { key: 2, code: 'SCN-02', name: '주말 러시', lamMult: 1.5, staffDelta: 0, dineShift: 0.05, tolBoost: 0, outside: null, note: '유입 1.5배' },
  { key: 3, code: 'SCN-03', name: '폭우', lamMult: 0.6, staffDelta: 0, dineShift: 0.15, tolBoost: -1, outside: 0, note: '밖에 줄을 서지 않는다' },
  { key: 4, code: 'SCN-16', name: '바이럴 폭주', lamMult: 2.2, staffDelta: 0, dineShift: 0.05, tolBoost: 3, outside: 8, note: '유입 2.2배, 줄을 더 참는다' },
  { key: 5, code: 'SCN-12', name: '직원 1명 이탈', lamMult: 1, staffDelta: -1, dineShift: 0, tolBoost: 0, outside: null, note: '피크 인력 -1' },
  { key: 6, code: 'SCN-20', name: '복합 위기', lamMult: 1.4, staffDelta: -1, dineShift: 0.1, tolBoost: -1, outside: 1, note: '유입 1.4배 + 인력 -1' },
];
