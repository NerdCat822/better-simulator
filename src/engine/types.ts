// 엔진 전체가 공유하는 타입. 단위: 길이 m, 시간 s(동선) / 월(재무), 금액 만원(별도 표기 없으면).

export type BizType = 'cafe' | 'bakery' | 'popup' | 'wine';
export type FlowKind = 'counter' | 'browse' | 'table';

export type FixtureKind =
  | 'pos'
  | 'pickup'
  | 'kiosk'
  | 'display'
  | 'shelf'
  | 'table2'
  | 'table4'
  | 'communal'
  | 'barseat'
  | 'bench'
  | 'plant'
  | 'kitchen'
  | 'host';

export type Rot = 0 | 90 | 180 | 270;
export type Tier = 0 | 1 | 2;

export interface Pt {
  x: number;
  z: number;
}

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** 집기 하나. (x, z)는 중심, rot 0에서 정면은 +z(가게 앞쪽)를 본다. */
export interface Fixture {
  id: string;
  kind: FixtureKind;
  x: number;
  z: number;
  rot: Rot;
}

/** 문은 항상 전면 벽(z = D)에 있다. */
export interface Door {
  x: number;
  w: number;
  role: 'in' | 'out' | 'both';
}

export interface Plate {
  W: number;
  D: number;
  doors: Door[];
}

export interface Layout {
  plate: Plate;
  fixtures: Fixture[];
}

/** 배치 외의 운영 설계 */
export interface Ops {
  staff: number; // 피크 시간대 근무 인원
  price: Tier; // 가성비 / 표준 / 프리미엄
  ingredient: Tier; // 재료 등급
  interior: Tier; // 인테리어 등급
  hours: Tier; // 영업시간 옵션
  delivery: boolean;
}

export interface Design {
  arch: number;
  name: string;
  layout: Layout;
  ops: Ops;
}

/** 설계안을 만드는 유전자. 500개 설계안은 이 공간을 고르게 표본한다. */
export interface Genes {
  arch: number;
  seatDensity: number; // 0..1 — 좌석(진열) 밀도
  door: 0 | 1 | 2; // 좌 / 중앙 / 우
  cpos: 0 | 1 | 2; // 카운터 위치
  twoDoors: boolean;
  split: boolean; // 픽업대 분리
  pickNear: boolean; // 픽업대를 문 쪽에 둘지
  display: 0 | 1 | 2; // 없음 / 입구 앞 / 안쪽
  gap: number; // 입구–진열대 간격 0(좁음)..1(넓음)
  bench: boolean;
  kiosk: boolean;
  mirror: boolean;
  staff: number;
  price: Tier;
  ingredient: Tier;
  interior: Tier;
  hours: Tier;
  delivery: boolean;
  jitter: number; // 배치 변주용 시드
}

// ───────────────────────── 상권 ─────────────────────────

export type DistrictProfile = 'office' | 'trendy' | 'residential' | 'night' | 'tourist' | 'campus';

export interface District {
  id: string;
  name: string;
  gu: string;
  kind: '발달상권' | '골목상권' | '관광특구' | '전통시장';
  profile: DistrictProfile;
  keywords: string[];
  footWeekday: number; // 점포 앞 일 통행인구(명)
  footWeekend: number;
  rentPerPy: number; // 1층 월 임대료 (만원/평)
  premiumPerPy: number; // 권리금 (만원/평)
  comp: Record<BizType, number>; // 반경 내 동종 점포 수
  fit: Record<BizType, number>; // 업종 적합도
  priceSens: number; // 가격 민감도
  wInterior: number; // 인테리어 민감도
  dineBias: number; // 매장 이용 비중 가감
  residents: number; // 배후 거주 지수 0..1
  trend: number; // 연 성장률
  note: string;
}

export interface Site {
  district: District;
  biz: BizType;
  areaPy: number; // 평
  budget: number; // 만원
  aspect: number; // 가로:세로
  ownerDraw: number; // 점주 생활비(월, 만원)
  loanRate: number; // 연이율
  startMonth: number; // 개업 월 0..11
}

// ───────────────────────── 동선 ─────────────────────────

export interface Path {
  pts: Pt[];
  cum: number[]; // 누적 길이
  len: number;
}

export interface NavIssue {
  code: 'door' | 'order' | 'pickup' | 'route' | 'none';
  msg: string;
}

export interface OrderPoint {
  pt: Pt;
  kind: 'pos' | 'kiosk';
  fixtureId: string;
}

export interface NavTable {
  fixtureId: string;
  kind: FixtureKind;
  cap: number;
  seats: Pt[];
  access: Pt;
  reachable: boolean;
}

export interface NavDisplay {
  fixtureId: string;
  slots: Pt[];
}

export interface NavMetrics {
  walkOrder: number; // 입구 → 주문
  walkPickup: number; // 주문 → 픽업
  walkExit: number; // 픽업(주문) → 출구
  walkTotal: number;
  aisleMin: number; // 주 동선 최소 통로 폭
  aisleQueue: number;
  aislePickup: number;
  entryGap: number; // 문 안쪽 첫 장애물까지 거리
  doorCap: number;
  queueCap: number; // 실내 대기 슬롯
  pickupCap: number; // 픽업 대기 수용
  seats: number;
  seatsEff: number; // 일행 크기를 반영한 유효 좌석
  tables: number;
  standCap: number; // 실내 수용 인원(서 있는 기준)
  freeArea: number;
  walkCells: number;
  crossExit: number; // 줄과 퇴장 동선이 겹치는 길이
  crossPick: number;
  browseSlots: number;
  waitCap: number;
}

export interface Nav {
  ok: boolean;
  issues: NavIssue[];
  nx: number;
  nz: number;
  free: Uint8Array;
  walk: Uint8Array;
  plate: Plate;
  rects: Rect[];
  entrance: Pt;
  exit: Pt;
  sameDoor: boolean;
  order: OrderPoint[];
  queue: { slots: Pt[]; capIn: number; path: Path };
  pickup: { pt: Pt; fixtureId: string; zone: Pt[]; overflow: Pt[]; cap: number } | null;
  displays: NavDisplay[];
  tables: NavTable[];
  waitSlots: Pt[];
  staffSpots: Pt[];
  paths: { toOrder: Path; toPickup: Path | null; toExit: Path };
  conflicts: { exitSlots: number[]; pickSlots: number[]; queueInZone: number[]; entryThroughPick: boolean };
  m: NavMetrics;
  routeCache: Map<number, Path>;
}

// ───────────────────────── 피크 시뮬레이션 ─────────────────────────

export interface PeakStats {
  arrivals: number;
  served: number;
  lost: number;
  lostQueue: number;
  lostDoor: number;
  lostSeat: number;
  lostRenege: number;
  lostCrowd: number;
  conv: number;
  servedRate: number; // 명/분
  waitQ: number; // 줄 서는 시간 평균(s)
  waitQ90: number;
  waitTotal: number; // 도착→수령
  waitTotal90: number;
  peakQueue: number;
  meanQueue: number;
  peakPickup: number;
  meanPickup: number;
  holdSec: number; // 동선이 막혀 멈춰 선 시간(초·인)
  overflowFrac: number; // 픽업존 초과 시간 비율
  inSystem: number;
  seatUtil: number;
  windowSec: number;
}

export interface PeakSeries {
  t: number[];
  queue: number[];
  pickup: number[];
  served: number[];
  arrivals: number[];
  lost: number[];
}

/** 유입률 → 처리율 응답 곡선 */
export interface Curve {
  lam: Float32Array;
  served: Float32Array;
  wait: Float32Array;
  waitQ: Float32Array;
  hold: Float32Array;
  cap: number;
}

// ───────────────────────── 재무 ─────────────────────────

export type Status = 0 | 1 | 2; // 0 폐업 · 1 위태 · 2 생존

export interface Capex {
  deposit: number;
  premium: number;
  interior: number;
  equip: number;
  furniture: number;
  opening: number;
  total: number;
  sunk: number; // 보증금 제외 회수 불가 투자
}

export interface Funding {
  capex: Capex;
  loan: number;
  reserve: number; // 개업 시점 운영자금
  feasible: boolean;
}

export interface MonthRow {
  t: number;
  pax: number; // 월 이용객(배달 제외)
  pot: number; // 잠재 수요(막힘이 없었다면)
  flowLoss: number; // 줄·동선 때문에 놓친 손님
  seatLoss: number; // 자리가 없어 놓친 손님
  wait: number; // 평소보다 더 기다린 시간(s)
  revenue: number;
  delivery: number; // 그중 배달 매출
  cogs: number;
  labor: number;
  rent: number;
  util: number;
  fees: number;
  vat: number;
  interest: number;
  owner: number;
  oneTime: number;
  net: number;
  cash: number;
  cum: number;
  rep: number;
  shock: boolean; // 위기가 걸려 있는 달
}

export interface Projection {
  status: Status;
  collapseMonth: number; // 0 = 없음
  cum36: number; // 36개월 누적 순익(초기 매몰투자 차감)
  minCash: number;
  avgNet12: number; // 마지막 12개월(또는 폐업 직전까지) 월평균 순익
  bep: number; // 손익분기 월 (0 = 미도달)
  score: number;
  cause: number; // 가장 큰 부담 요인 (CAUSES)
  avgRev: number; // 영업한 달의 월평균 매출
  funding: Funding;
  rows?: MonthRow[];
}

// ───────────────────────── 위기·대응 ─────────────────────────

export type ScenarioGroup = '기준' | '수요' | '날씨' | '원가' | '경쟁' | '비용' | '운영' | '평판' | '금융' | '규제' | '복합';

export interface ShockFx {
  demand: number;
  weekday: number;
  weekend: number;
  costMain: number;
  costSub: number;
  rent: number;
  wage: number;
  util: number;
  ticket: number;
  rateAdd: number;
  staffDelta: number;
  ctx: number; // 일간 컨텍스트 id
  repHit: number;
  oneTime: number;
  delivery: number;
}

export interface Scenario {
  idx: number;
  id: string;
  code: string; // SCN-01
  name: string;
  short: string;
  group: ScenarioGroup;
  desc: string;
  onsets: number[]; // 파산 에이전트가 고를 수 있는 발생 시점
}

export type ActionId =
  | 'price+'
  | 'price-'
  | 'ingr+'
  | 'ingr-'
  | 'interior+'
  | 'staff+'
  | 'staff-'
  | 'kiosk'
  | 'seats-'
  | 'seats+'
  | 'hours+'
  | 'hours-'
  | 'delivery';

export type PreOpId =
  | 'budget'
  | 'seats-'
  | 'seats--'
  | 'seats+'
  | 'split'
  | 'display'
  | 'bench'
  | 'kiosk'
  | 'staff+'
  | 'staff-'
  | 'price+'
  | 'price-'
  | 'hours+'
  | 'hours-'
  | 'delivery';

export interface Attack {
  scn: number;
  onset: number;
  intensity: number;
}

export interface Response {
  t: number;
  act: ActionId;
}

/** 셀 하나(설계안 × 위기) 요약 — 워커가 타입드 배열로 보낸다. */
export interface CellSummary {
  statusB: Status;
  statusA: Status;
  monthB: number;
  monthA: number;
  cumB: number;
  cumA: number;
  netB: number;
  netA: number;
  minCashA: number;
  bepA: number;
  onset: number;
  rounds: number;
  acts: ActionId[];
  causeB: number;
  causeA: number;
}
