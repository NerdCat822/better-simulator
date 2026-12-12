// 집기·업종 카탈로그.
// ⚠️ 여기의 수치는 모두 "가정치"다. 공개 통계에서 직접 가져온 값이 아니라
//    모델이 그럴듯한 범위에서 움직이도록 잡은 초기값이므로, 실제 창업 판단에는
//    본인 견적·실측값으로 바꿔 넣어야 한다. (README의 "가정과 한계" 참고)

import type { BizType, DistrictProfile, FixtureKind, FlowKind, Pt } from './types';

// ───────────────────────── 집기 ─────────────────────────

export interface FixtureSpec {
  kind: FixtureKind;
  name: string;
  w: number; // rot 0 기준 가로(x)
  d: number; // 세로(z)
  h: number; // 높이
  seats: number;
  seatEff: number; // 일행 크기 대비 좌석 활용률
  wait: number; // 대기 수용(벤치)
  role: 'service' | 'seating' | 'display' | 'decor';
  seatPts: Pt[]; // 좌석 로컬 좌표
  browsePts: Pt[]; // 구경 위치 로컬 좌표
}

const row = (xs: number[], z: number): Pt[] => xs.map((x) => ({ x, z }));

export const FIX: Record<FixtureKind, FixtureSpec> = {
  pos: { kind: 'pos', name: '주문·POS 바', w: 1.8, d: 1.5, h: 1.05, seats: 0, seatEff: 0, wait: 0, role: 'service', seatPts: [], browsePts: [] },
  pickup: { kind: 'pickup', name: '픽업 바', w: 1.5, d: 1.5, h: 1.05, seats: 0, seatEff: 0, wait: 0, role: 'service', seatPts: [], browsePts: [] },
  kiosk: { kind: 'kiosk', name: '키오스크', w: 0.6, d: 0.6, h: 1.5, seats: 0, seatEff: 0, wait: 0, role: 'service', seatPts: [], browsePts: [] },
  display: {
    kind: 'display', name: '진열대', w: 1.5, d: 0.9, h: 1.1, seats: 0, seatEff: 0, wait: 0, role: 'display', seatPts: [],
    browsePts: [{ x: -0.45, z: 0.75 }, { x: 0.45, z: 0.75 }, { x: -1.05, z: 0 }, { x: 1.05, z: 0 }, { x: 0, z: -0.75 }],
  },
  shelf: {
    kind: 'shelf', name: '벽 선반', w: 2.1, d: 0.6, h: 1.7, seats: 0, seatEff: 0, wait: 0, role: 'display', seatPts: [],
    browsePts: row([-0.6, 0, 0.6], 0.6),
  },
  table2: { kind: 'table2', name: '2인 테이블', w: 0.6, d: 1.5, h: 0.74, seats: 2, seatEff: 0.72, wait: 0, role: 'seating', seatPts: [{ x: 0, z: -0.52 }, { x: 0, z: 0.52 }], browsePts: [] },
  table4: {
    kind: 'table4', name: '4인 테이블', w: 1.2, d: 1.8, h: 0.74, seats: 4, seatEff: 0.5, wait: 0, role: 'seating',
    seatPts: [...row([-0.3, 0.3], -0.66), ...row([-0.3, 0.3], 0.66)], browsePts: [],
  },
  communal: {
    kind: 'communal', name: '커뮤널 테이블', w: 2.4, d: 1.8, h: 0.76, seats: 8, seatEff: 0.82, wait: 0, role: 'seating',
    seatPts: [...row([-0.9, -0.3, 0.3, 0.9], -0.66), ...row([-0.9, -0.3, 0.3, 0.9], 0.66)], browsePts: [],
  },
  barseat: { kind: 'barseat', name: '바 좌석', w: 2.4, d: 0.9, h: 1.05, seats: 4, seatEff: 0.85, wait: 0, role: 'seating', seatPts: row([-0.9, -0.3, 0.3, 0.9], 0.22), browsePts: [] },
  bench: { kind: 'bench', name: '대기 벤치', w: 2.1, d: 0.6, h: 0.45, seats: 0, seatEff: 0, wait: 3, role: 'seating', seatPts: row([-0.7, 0, 0.7], 0.05), browsePts: [] },
  plant: { kind: 'plant', name: '화분', w: 0.6, d: 0.6, h: 1.3, seats: 0, seatEff: 0, wait: 0, role: 'decor', seatPts: [], browsePts: [] },
  kitchen: { kind: 'kitchen', name: '제빵실', w: 3.0, d: 2.1, h: 1.15, seats: 0, seatEff: 0, wait: 0, role: 'service', seatPts: [], browsePts: [] },
  host: { kind: 'host', name: '안내대', w: 0.6, d: 0.6, h: 1.1, seats: 0, seatEff: 0, wait: 0, role: 'service', seatPts: [], browsePts: [] },
};

/** 사용자가 3D에서 직접 추가할 수 있는 집기 */
export const ADDABLE: Record<BizType, FixtureKind[]> = {
  cafe: ['table2', 'table4', 'communal', 'barseat', 'bench', 'display', 'kiosk', 'plant'],
  bakery: ['table2', 'table4', 'communal', 'bench', 'display', 'kiosk', 'plant'],
  popup: ['display', 'shelf', 'bench', 'kiosk', 'plant'],
  wine: ['table2', 'table4', 'communal', 'barseat', 'bench', 'plant'],
};

// ───────────────────────── 업종 ─────────────────────────

export interface FlowParams {
  party: [number, number, number, number]; // 일행 1~4명 분포
  orderTime: number; // 주문·결제 평균(s)
  orderCv: number;
  orderPerExtra: number; // 일행 1명 추가당 가산(s)
  kioskTime: number;
  makeTime: number; // 1잔 제조(s) — 0이면 제조 없음
  makeCv: number;
  itemsPerPax: number;
  makeShare: number; // 제조가 필요한 주문 비율
  machineSlots: number; // 동시에 만들 수 있는 수
  handoff: number;
  browseProb: number; // 진열대를 들르는 비율
  browseTime: number;
  browseMin: number;
  browseMax: number;
  buyProb: number; // 구경 뒤 구매 전환(browse 흐름)
  tolQueue: number; // 감당하는 줄 길이(명)
  tolSd: number;
  patience: number; // 줄에서 버티는 시간(s)
  outside: number; // 문 밖까지 서 주는 인원
  warmup: number;
  window: number;
  walkSpeed: number;
  taskGreet: number; // 테이블 서비스(table 흐름)
  taskServe: number;
  taskClean: number;
}

export interface BizParams {
  id: BizType;
  name: string;
  flow: FlowKind;
  archNames: string[];
  kappa: number; // 통행인구 대비 기본 유입률
  compRef: number; // 경쟁 밀도 기준
  ticket: [number, number, number]; // 객단가(원)
  cogs: [number, number, number]; // 1인당 원가(원)
  costMix: { main: number; sub: number }; // 원가 중 주원료·부원료 비중
  costNames: { main: string; sub: string };
  wastePct: number; // 폐기·재고 손실(매출 대비)
  equip: number; // 설비·집기(만원)
  interiorPerPy: [number, number, number]; // 평당 인테리어(만원)
  furniturePerSeat: number; // 좌석(진열 단위)당 가구비(만원)
  utilBase: number;
  utilPerPy: number;
  extraStaffHours: number; // 매일 고정으로 더 드는 인력시간
  hoursOpt: Array<[number, number]>; // [개점, 폐점) — 24 초과는 익일
  affinity: number[]; // 시간대별 방문 성향(24)
  dineIn: number; // 매장 이용 기본 비중
  dwellMin: number;
  fallback: number; // 좌석이 없을 때 포장으로 돌아서는 비율
  season: number[]; // 1~12월
  peakiness: number; // 한 시간 안에서 피크에 몰리는 정도
  deliveryBase: number; // 배후 거주 지수 1일 때 하루 배달 주문
  rentMult: number;
  premiumMult: number;
  depositMonths: number;
  refreshEvery: number; // 시즌 교체 주기(월) — 0이면 없음
  refreshPct: number; // 교체 때마다 드는 인테리어비 비율
  novelty: number; // 교체 사이 월 수요 감소율
  wInterior: number; // 인테리어 민감도 배수
  seatsPerPy: [number, number]; // 밀도 0→1에서 평당 좌석(진열 단위)
  flowP: FlowParams;
}

const hoursArr = (pairs: Record<number, number>): number[] => {
  const a = new Array<number>(24).fill(0);
  for (const k of Object.keys(pairs)) a[Number(k)] = pairs[Number(k)]!;
  return a;
};

const COUNTER_ARCH = ['일자형 카운터', '익스프레스 바', '아일랜드 바', '라운지형', '코너 카운터'];

export const BIZ: Record<BizType, BizParams> = {
  cafe: {
    id: 'cafe', name: '카페', flow: 'counter', archNames: COUNTER_ARCH,
    kappa: 0.0105, compRef: 40,
    ticket: [4800, 6200, 7900], cogs: [1750, 2300, 3050],
    costMix: { main: 0.45, sub: 0.3 }, costNames: { main: '원두', sub: '우유·부재료' },
    wastePct: 0.01, equip: 2400, interiorPerPy: [170, 270, 410], furniturePerSeat: 16,
    utilBase: 38, utilPerPy: 2.8, extraStaffHours: 0,
    hoursOpt: [[10, 20], [8, 20], [8, 22]],
    affinity: hoursArr({ 7: 0.55, 8: 1.0, 9: 0.9, 10: 0.8, 11: 0.9, 12: 1.15, 13: 1.2, 14: 1.1, 15: 1.05, 16: 1.0, 17: 0.85, 18: 0.7, 19: 0.65, 20: 0.55, 21: 0.4 }),
    dineIn: 0.5, dwellMin: 55, fallback: 0.45,
    season: [0.93, 0.92, 0.99, 1.03, 1.06, 1.05, 1.02, 1.01, 1.02, 1.03, 0.99, 0.97],
    peakiness: 1.9, deliveryBase: 10,
    rentMult: 1, premiumMult: 1, depositMonths: 10, refreshEvery: 0, refreshPct: 0, novelty: 0,
    wInterior: 1, seatsPerPy: [0.55, 2.3],
    flowP: {
      party: [0.5, 0.36, 0.1, 0.04], orderTime: 24, orderCv: 0.4, orderPerExtra: 7, kioskTime: 34,
      makeTime: 66, makeCv: 0.3, itemsPerPax: 1.1, makeShare: 1, machineSlots: 3, handoff: 4,
      browseProb: 0.12, browseTime: 25, browseMin: 1, browseMax: 1, buyProb: 1,
      tolQueue: 7, tolSd: 2, patience: 300, outside: 4, warmup: 180, window: 600, walkSpeed: 1.05,
      taskGreet: 0, taskServe: 0, taskClean: 0,
    },
  },
  bakery: {
    id: 'bakery', name: '베이커리', flow: 'counter', archNames: COUNTER_ARCH,
    kappa: 0.0075, compRef: 12,
    ticket: [7800, 10200, 13500], cogs: [2900, 3900, 5300],
    costMix: { main: 0.55, sub: 0.3 }, costNames: { main: '밀가루·버터', sub: '유제품·부재료' },
    wastePct: 0.06, equip: 5600, interiorPerPy: [180, 280, 420], furniturePerSeat: 16,
    utilBase: 65, utilPerPy: 4.2, extraStaffHours: 7,
    hoursOpt: [[9, 19], [8, 20], [8, 22]],
    affinity: hoursArr({ 7: 0.7, 8: 1.1, 9: 1.1, 10: 1.0, 11: 1.0, 12: 1.0, 13: 1.0, 14: 1.05, 15: 1.15, 16: 1.15, 17: 1.1, 18: 1.0, 19: 0.8, 20: 0.5, 21: 0.3 }),
    dineIn: 0.38, dwellMin: 50, fallback: 0.6,
    season: [1.0, 0.97, 1.0, 1.02, 1.03, 0.98, 0.94, 0.93, 1.0, 1.03, 1.04, 1.08],
    peakiness: 1.6, deliveryBase: 6,
    rentMult: 1, premiumMult: 1, depositMonths: 10, refreshEvery: 0, refreshPct: 0, novelty: 0,
    wInterior: 0.9, seatsPerPy: [0.4, 1.8],
    flowP: {
      party: [0.48, 0.38, 0.1, 0.04], orderTime: 32, orderCv: 0.4, orderPerExtra: 6, kioskTime: 42,
      makeTime: 45, makeCv: 0.3, itemsPerPax: 0.6, makeShare: 0.55, machineSlots: 2, handoff: 4,
      browseProb: 1, browseTime: 55, browseMin: 1, browseMax: 1, buyProb: 1,
      tolQueue: 6, tolSd: 2, patience: 300, outside: 3, warmup: 180, window: 600, walkSpeed: 1.0,
      taskGreet: 0, taskServe: 0, taskClean: 0,
    },
  },
  popup: {
    id: 'popup', name: '팝업·편집숍', flow: 'browse',
    archNames: ['루프형', '갤러리형', '히어로 진열', '런웨이형', '부티크형'],
    kappa: 0.010, compRef: 25,
    ticket: [16000, 27000, 44000], cogs: [8800, 14500, 23000],
    costMix: { main: 0.85, sub: 0.05 }, costNames: { main: '매입 원가', sub: '물류·포장' },
    wastePct: 0.02, equip: 700, interiorPerPy: [130, 230, 380], furniturePerSeat: 45,
    utilBase: 18, utilPerPy: 1.6, extraStaffHours: 4,
    hoursOpt: [[12, 20], [11, 21], [11, 22]],
    affinity: hoursArr({ 11: 0.7, 12: 0.9, 13: 1.0, 14: 1.1, 15: 1.15, 16: 1.15, 17: 1.1, 18: 1.05, 19: 0.95, 20: 0.75, 21: 0.5 }),
    dineIn: 0, dwellMin: 0, fallback: 0,
    season: [0.9, 0.88, 0.98, 1.04, 1.08, 1.0, 0.96, 0.95, 1.02, 1.08, 1.05, 1.12],
    peakiness: 1.5, deliveryBase: 0,
    rentMult: 2.2, premiumMult: 0.15, depositMonths: 4, refreshEvery: 6, refreshPct: 0.22, novelty: 0.035,
    wInterior: 1.3, seatsPerPy: [0.2, 0.65],
    flowP: {
      party: [0.3, 0.45, 0.15, 0.1], orderTime: 45, orderCv: 0.4, orderPerExtra: 4, kioskTime: 50,
      makeTime: 0, makeCv: 0, itemsPerPax: 0, makeShare: 0, machineSlots: 1, handoff: 0,
      browseProb: 1, browseTime: 70, browseMin: 1, browseMax: 3, buyProb: 0.26,
      tolQueue: 6, tolSd: 2, patience: 240, outside: 6, warmup: 240, window: 900, walkSpeed: 0.9,
      taskGreet: 0, taskServe: 0, taskClean: 0,
    },
  },
  wine: {
    id: 'wine', name: '와인바', flow: 'table',
    archNames: ['바 중심형', '테이블 중심형', '커뮤널형', '부스형', '코너 바'],
    kappa: 0.0040, compRef: 14,
    ticket: [27000, 41000, 60000], cogs: [10000, 15200, 22500],
    costMix: { main: 0.7, sub: 0.25 }, costNames: { main: '와인 수입가', sub: '식자재' },
    wastePct: 0.03, equip: 2100, interiorPerPy: [190, 300, 460], furniturePerSeat: 22,
    utilBase: 30, utilPerPy: 2.4, extraStaffHours: 7,
    hoursOpt: [[18, 24], [17, 25], [15, 25]],
    affinity: hoursArr({ 15: 0.15, 16: 0.25, 17: 0.5, 18: 0.85, 19: 1.1, 20: 1.2, 21: 1.15, 22: 0.95, 23: 0.7, 0: 0.45 }),
    dineIn: 1, dwellMin: 85, fallback: 0,
    season: [0.98, 0.95, 0.98, 1.0, 1.02, 1.0, 0.95, 0.93, 1.0, 1.04, 1.06, 1.14],
    peakiness: 1.2, deliveryBase: 0,
    rentMult: 1, premiumMult: 1, depositMonths: 10, refreshEvery: 0, refreshPct: 0, novelty: 0,
    wInterior: 1.15, seatsPerPy: [0.6, 1.9],
    flowP: {
      party: [0.06, 0.56, 0.16, 0.22], orderTime: 50, orderCv: 0.3, orderPerExtra: 0, kioskTime: 50,
      makeTime: 0, makeCv: 0, itemsPerPax: 0, makeShare: 0, machineSlots: 1, handoff: 0,
      browseProb: 0, browseTime: 0, browseMin: 0, browseMax: 0, buyProb: 1,
      tolQueue: 3, tolSd: 1, patience: 1200, outside: 1, warmup: 0, window: 5400, walkSpeed: 1.0,
      taskGreet: 70, taskServe: 80, taskClean: 60,
    },
  },
};

export const BIZ_ORDER: BizType[] = ['cafe', 'bakery', 'popup', 'wine'];

// ───────────────────────── 공통 상수 ─────────────────────────

export const TIER_NAMES = {
  price: ['가성비', '표준', '프리미엄'],
  ingredient: ['보급형', '표준', '스페셜티'],
  interior: ['실속형', '표준', '시그니처'],
} as const;

/** 2026년 적용 최저임금(시급, 원) */
export const MIN_WAGE = 10320;
/** 주휴수당·4대 보험·퇴직 적립을 더한 인건비 배수와 숙련 가산 */
export const LABOR_LOAD = 1.28;
export const SKILL_PREMIUM = 1.06;
/** 점주가 직접 서는 시간(일) · 근무일(월) */
export const OWNER_HOURS = 9;
export const OWNER_DAYS = 26;
export const DAYS_WD = 21.7;
export const DAYS_WE = 8.7;
export const PY = 3.3058; // 1평 = 3.3058㎡

// 시간대별 통행 분포(합 1로 정규화해서 쓴다). 상권 성격별 가정.
const norm = (a: number[]): number[] => {
  const s = a.reduce((x, y) => x + y, 0);
  return a.map((v) => v / s);
};

type Shape = { wd: number[]; we: number[]; peak: number };

export const PROFILE_SHAPE: Record<DistrictProfile, Shape> = {
  office: {
    wd: norm([0.4, 0.2, 0.2, 0.2, 0.3, 0.8, 2.2, 5.5, 9.0, 7.0, 5.0, 6.5, 11.0, 8.5, 5.0, 4.5, 4.8, 6.0, 8.5, 6.0, 3.5, 2.5, 1.5, 0.9]),
    we: norm([0.5, 0.3, 0.2, 0.2, 0.2, 0.4, 0.9, 1.8, 3.0, 4.5, 6.0, 7.5, 8.5, 8.5, 8.0, 7.5, 7.0, 6.5, 6.0, 5.0, 3.8, 2.8, 1.8, 1.0]),
    peak: 1.3,
  },
  trendy: {
    wd: norm([0.8, 0.4, 0.2, 0.2, 0.2, 0.3, 0.8, 1.8, 3.0, 3.6, 4.5, 6.0, 7.5, 7.8, 7.8, 7.6, 7.4, 7.6, 8.0, 7.6, 6.2, 4.6, 3.0, 1.6]),
    we: norm([1.0, 0.5, 0.3, 0.2, 0.2, 0.2, 0.5, 1.0, 1.8, 3.0, 4.8, 6.8, 8.4, 9.2, 9.4, 9.2, 8.8, 8.2, 7.6, 6.6, 5.2, 3.8, 2.4, 1.4]),
    peak: 1.0,
  },
  residential: {
    wd: norm([0.4, 0.2, 0.2, 0.2, 0.3, 0.9, 2.6, 5.6, 7.2, 5.6, 5.0, 5.4, 6.0, 5.6, 5.4, 5.8, 6.4, 7.4, 8.2, 7.4, 5.8, 4.2, 2.6, 1.2]),
    we: norm([0.5, 0.3, 0.2, 0.2, 0.2, 0.4, 1.0, 2.2, 3.8, 5.4, 6.8, 7.6, 7.8, 7.6, 7.4, 7.4, 7.4, 7.2, 6.8, 5.8, 4.4, 3.2, 2.0, 1.0]),
    peak: 0.9,
  },
  night: {
    wd: norm([2.4, 1.4, 0.8, 0.4, 0.3, 0.3, 0.6, 1.4, 2.4, 2.8, 3.2, 4.2, 5.4, 5.0, 4.4, 4.4, 4.8, 6.0, 8.2, 9.6, 9.8, 9.0, 7.4, 5.0]),
    we: norm([3.4, 2.2, 1.2, 0.6, 0.3, 0.3, 0.4, 0.8, 1.4, 2.2, 3.4, 4.8, 6.0, 6.4, 6.4, 6.4, 6.6, 7.2, 8.4, 9.4, 9.6, 9.0, 7.6, 5.6]),
    peak: 1.0,
  },
  tourist: {
    wd: norm([0.4, 0.2, 0.2, 0.2, 0.2, 0.3, 0.8, 1.8, 3.2, 5.0, 6.8, 8.0, 8.6, 8.8, 8.8, 8.6, 8.2, 7.6, 6.8, 5.6, 4.2, 3.0, 1.8, 0.9]),
    we: norm([0.5, 0.3, 0.2, 0.2, 0.2, 0.2, 0.6, 1.4, 2.8, 4.8, 7.0, 8.6, 9.2, 9.4, 9.4, 9.2, 8.6, 7.6, 6.4, 5.0, 3.6, 2.6, 1.6, 0.8]),
    peak: 1.05,
  },
  campus: {
    wd: norm([0.8, 0.4, 0.2, 0.2, 0.2, 0.4, 1.2, 3.2, 6.0, 6.4, 6.0, 7.0, 8.6, 7.4, 6.4, 6.4, 6.6, 7.2, 7.6, 6.8, 5.4, 4.2, 3.0, 1.6]),
    we: norm([1.2, 0.6, 0.3, 0.2, 0.2, 0.3, 0.6, 1.2, 2.2, 3.6, 5.2, 6.8, 7.8, 8.2, 8.2, 8.0, 7.8, 7.8, 7.8, 7.2, 6.0, 4.6, 3.2, 1.8]),
    peak: 1.15,
  },
};
