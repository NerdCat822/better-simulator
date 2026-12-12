// 검증 16항 — 제안 설계를 화면에 올리기 전에 매번 다시 확인한다.
// 구조(동선이 이어지는가) · 공간(폭과 여유) · 흐름(피크를 실제로 돌려 본다) · 재무(자금과 36개월 생존)

import { FIX } from './catalog';
import { canPlace } from './geom';
import { Shop, makeSiteCtx, project, standardPeak } from './finance';
import { simulatePeak } from './peak';
import { hash32 } from './rng';
import type { Design, PeakStats, Site } from './types';

export type CheckGroup = '구조' | '공간' | '흐름' | '재무';

export interface Check {
  id: string;
  group: CheckGroup;
  name: string;
  pass: boolean;
  value: string;
  limit: string;
}

export interface VerifyReport {
  checks: Check[];
  passed: number;
  total: number;
  peak: { lambda: number; hour: number; weekend: boolean };
  std: PeakStats;
  rush: PeakStats;
}

/** 표준 피크 / 러시를 몇 번씩 돌려 평균할지. 표본이 작으면 통과 여부가 운에 좌우된다. */
export const VERIFY_RUNS = 8;
export const VERIFY_RUSH_RUNS = 4;
/** k번째 검증 실행의 시드(실험실 탭이 같은 실행을 다시 그릴 때도 쓴다) */
export const verifySeed = (seed: number, k: number): number => hash32(seed, 'verify', k);

/** 줄·동선 때문에 놓친 손님 수(자리가 없어 돌아선 손님은 좌석 수의 문제라 따로 센다) */
export const flowLost = (st: PeakStats): number => st.lostQueue + st.lostDoor + st.lostRenege + st.lostCrowd;

const m1 = (v: number): string => `${v.toFixed(1)}m`;
const pc = (v: number): string => `${(v * 100).toFixed(0)}%`;
const sec = (v: number): string => (v >= 90 ? `${(v / 60).toFixed(1)}분` : `${v.toFixed(0)}초`);

function avgStats(runs: PeakStats[]): PeakStats {
  const out = { ...runs[0]! };
  const keys = Object.keys(out) as Array<keyof PeakStats>;
  for (const k of keys) {
    let s = 0;
    for (const r of runs) s += r[k];
    out[k] = s / runs.length;
  }
  return out;
}

export function verifyDesign(site: Site, design: Design, seed: number): VerifyReport {
  const sc = makeSiteCtx(site);
  const bp = sc.bp;
  const shop = new Shop(sc, design.layout, hash32(seed, 'crv'));
  const nav = shop.nav;
  const m = nav.m;
  const flow = bp.flow;
  const checks: Check[] = [];
  const add = (id: string, group: CheckGroup, name: string, pass: boolean, value: string, limit: string): void => {
    checks.push({ id, group, name, pass, value, limit });
  };
  const has = (code: string): boolean => nav.issues.some((i) => i.code === code);

  // ── 구조
  add('route-in', '구조', flow === 'table' ? '문에서 좌석까지 길이 이어진다' : '문에서 주문대까지 길이 이어진다', !has('door') && !has('order') && (flow === 'table' || m.walkOrder > 0), flow === 'table' ? `${m.tables}개 테이블` : m1(m.walkOrder), '끊김 없음');
  add('route-out', '구조', flow === 'counter' ? '주문 → 픽업 → 출구가 이어진다' : '출구까지 길이 이어진다', nav.ok && !has('pickup') && !has('route'), m1(m.walkTotal), '끊김 없음');
  const dead = nav.tables.filter((t) => !t.reachable).length;
  const emptyDisp = flow === 'browse' ? design.layout.fixtures.filter((f) => FIX[f.kind].role === 'display').length - nav.displays.length : 0;
  add('reach', '구조', flow === 'browse' ? '모든 진열대 앞에 설 자리가 있다' : '모든 좌석에 닿을 수 있다', dead === 0 && emptyDisp <= 0, flow === 'browse' ? `막힌 진열 ${Math.max(0, emptyDisp)}` : `막힌 좌석 ${dead}`, '0');
  let clash = 0;
  for (const f of design.layout.fixtures) if (!canPlace(design.layout, f, f.id)) clash += 1;
  add('overlap', '구조', '집기가 겹치거나 벽·문을 넘지 않는다', clash === 0, `${clash}건`, '0건');

  // ── 공간
  add('aisle', '공간', '주 동선 통로 폭', m.aisleMin >= 0.9 - 1e-6, m1(m.aisleMin), '0.9m 이상');
  add('entry', '공간', '입구 안쪽 여유', m.entryGap >= 1.2 - 1e-6, m1(m.entryGap), '1.2m 이상');
  if (flow === 'table') add('queue', '공간', '입구 대기 자리', m.waitCap >= 2, `${m.waitCap}명`, '2명 이상');
  else add('queue', '공간', '실내 대기 줄 수용', m.queueCap >= 4, `${m.queueCap}명`, '4명 이상');
  if (flow === 'counter') {
    const mixed = nav.conflicts.queueInZone.length;
    add('pickup', '공간', '픽업 대기 공간이 줄과 겹치지 않는다', m.pickupCap >= 4 && mixed === 0, `${m.pickupCap}명 · 겹침 ${mixed}`, '4명 이상 · 겹침 0');
  } else if (flow === 'browse') {
    const per = nav.displays.length > 0 ? m.browseSlots / nav.displays.length : 0;
    add('pickup', '공간', '진열대마다 구경할 자리', per >= 2, `${per.toFixed(1)}자리`, '2자리 이상');
  } else {
    add('pickup', '공간', '테이블 수', m.tables >= 3, `${m.tables}개`, '3개 이상');
  }
  const cross = nav.conflicts.exitSlots.length;
  add('cross', '공간', '줄이 나가는 길을 막지 않는다', cross <= 2, `겹침 ${(cross * 0.6).toFixed(1)}m`, '1.2m 이하');
  if (flow === 'browse') add('room', '공간', '실내 수용 인원', m.standCap >= 12, `${m.standCap}명`, '12명 이상');
  else add('room', '공간', '좌석당 여유 바닥', m.seats === 0 || m.freeArea / m.seats >= 1.0, m.seats > 0 ? `${(m.freeArea / m.seats).toFixed(1)}㎡` : '좌석 없음', '1.0㎡ 이상');

  // ── 흐름: 표준 피크와 러시를 실제로 돌려 본다
  const peak = standardPeak(sc, design.ops);
  const run = (mult: number, k: number): PeakStats =>
    simulatePeak({ nav, bp, staff: design.ops.staff, lambda: peak.lambda * mult, dineIn: sc.dine, seed: verifySeed(seed, k), seatMode: 'real' });
  const runs = (mult: number, k0: number, n: number): PeakStats[] => Array.from({ length: n }, (_, k) => run(mult, k0 + k));
  const empty: PeakStats = {
    arrivals: 0, served: 0, lost: 0, lostQueue: 0, lostDoor: 0, lostSeat: 0, lostRenege: 0, lostCrowd: 0, conv: 0, servedRate: 0, waitQ: 0, waitQ90: 0,
    waitTotal: 0, waitTotal90: 0, peakQueue: 0, meanQueue: 0, peakPickup: 0, meanPickup: 0, holdSec: 0, overflowFrac: 0, inSystem: 0, seatUtil: 0, windowSec: 1,
  };
  const std = nav.ok ? avgStats(runs(1, 0, VERIFY_RUNS)) : empty;
  const rush = nav.ok ? avgStats(runs(1.5, 100, VERIFY_RUSH_RUNS)) : empty;
  // 테이블형은 자리를 못 잡고 돌아선 손님 전체를, 그 외는 줄·동선 때문에 놓친 손님만 본다
  const lostN = flow === 'table' ? std.lost : flowLost(std);
  const lossRate = std.arrivals > 0 ? lostN / std.arrivals : nav.ok ? 0 : 1;
  const lossLimit = flow === 'table' ? 0.15 : 0.08;
  const seatRate = std.arrivals > 0 ? std.lostSeat / std.arrivals : 0;
  add(
    'loss', '흐름', flow === 'table' ? '표준 피크에 자리를 못 잡고 돌아선 손님' : '표준 피크에 줄·동선 때문에 놓친 손님', nav.ok && lossRate <= lossLimit,
    flow !== 'table' && seatRate >= 0.005 ? `${pc(lossRate)} · 만석 ${pc(seatRate)} 별도` : pc(lossRate), `${pc(lossLimit)} 이하`,
  );
  const wait = flow === 'counter' ? std.waitTotal : std.waitQ;
  const waitLimit = flow === 'counter' ? 240 : flow === 'browse' ? 150 : 600;
  add('wait', '흐름', flow === 'counter' ? '표준 피크 평균 대기(주문~수령)' : flow === 'browse' ? '표준 피크 계산 대기' : '표준 피크 착석 대기', nav.ok && wait <= waitLimit, sec(wait), `${sec(waitLimit)} 이하`);
  const jam = rush.windowSec > 0 ? Math.max(rush.overflowFrac, rush.holdSec / rush.windowSec) : 0;
  add('rush', '흐름', '러시(1.5배)에도 동선이 막히지 않는다', nav.ok && jam <= 0.25, `정체 ${pc(jam)}`, '25% 이하');
  const again = nav.ok ? run(1, 0) : empty;
  const first = nav.ok ? run(1, 0) : empty;
  const same = again.served === first.served && again.lost === first.lost && Math.abs(again.waitTotal - first.waitTotal) < 1e-9;
  add('repro', '흐름', '같은 조건이면 같은 결과가 나온다', same, same ? '일치' : '불일치', '재현 가능');

  // ── 재무
  const f = shop.funding(design.ops.interior);
  const months = sc.fixedMonthly > 0 ? f.reserve / sc.fixedMonthly : 0;
  add('fund', '재무', '예산 안에서 개업하고 운영자금이 남는다', f.feasible && months >= 2, f.feasible ? `운영자금 ${months.toFixed(1)}개월분` : '자금 부족', '2개월분 이상');
  const base = project(sc, [{ from: 1, shop, ops: design.ops, cost: 0 }], null);
  add('survive', '재무', '위기가 없을 때 36개월을 버틴다', base.status === 2, base.status === 2 ? `월 ${Math.round(base.avgNet12)}만` : base.status === 1 ? '적자 지속' : `${base.collapseMonth}개월째 자금 소진`, '흑자 생존');

  return { checks, passed: checks.filter((c) => c.pass).length, total: checks.length, peak, std, rush };
}
