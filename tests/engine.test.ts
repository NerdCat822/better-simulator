import { describe, expect, it } from 'vitest';
import {
  ACTIONS, BIZ, BIZ_ORDER, CF, CU, DISTRICTS, DISTRICT_BY_ID, FIX, INTENSITY, Lab, N_SCN, PeakSim, SCENARIOS, Shop,
  applyAction, buildCurve, buildFamily, buildNav, canPlace, cellF, cellU, curveSeed, curveServed, defaultSite, evaluateDesign, footprint,
  generateLayout, hash32, inspectCell, makeSiteCtx, matchAddress, mergeChunk, mulberry32, newFx, newResult, noviceGenes, opsOfGenes, overlap,
  pickVetted, project, rankFamilies, runCell, runRange, sampleGenes, shockAt, simulatePeak, statsOf, toWorld, verifyDesign, vetFamily, worstOnset,
} from '../src/engine';
import type { BizType, Layout, Site, State } from '../src/engine';

const site = (biz: BizType = 'cafe', district = 'seongsu', areaPy = 15, budget = 20000): Site => ({ ...defaultSite(DISTRICT_BY_ID[district]!, biz), areaPy, budget });

function noOverlap(layout: Layout): boolean {
  const fs = layout.fixtures;
  for (let i = 0; i < fs.length; i++) {
    const a = footprint(fs[i]!);
    if (a.x0 < -1e-6 || a.z0 < -1e-6 || a.x1 > layout.plate.W + 1e-6 || a.z1 > layout.plate.D + 1e-6) return false;
    for (let j = i + 1; j < fs.length; j++) if (overlap(a, footprint(fs[j]!))) return false;
  }
  return true;
}

describe('난수·기하', () => {
  it('같은 시드는 같은 수열을 낸다', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 100; i++) expect(a()).toBe(b());
    expect(hash32(1, 'a', 2)).toBe(hash32(1, 'a', 2));
    expect(hash32(1, 'a', 2)).not.toBe(hash32(1, 'a', 3));
  });

  it('회전 90°에서 집기의 앞(+z)은 +x를 향한다', () => {
    const p = toWorld({ x: 2, z: 2, rot: 90 }, 0, 1);
    expect(p.x).toBeCloseTo(3);
    expect(p.z).toBeCloseTo(2);
    const r = footprint({ kind: 'table2', rot: 90, x: 3, z: 3 });
    expect(r.x1 - r.x0).toBeCloseTo(FIX.table2.d);
    expect(r.z1 - r.z0).toBeCloseTo(FIX.table2.w);
  });
});

describe('상권 데이터', () => {
  it('30개 상권이 모두 유효한 값을 가진다', () => {
    expect(DISTRICTS.length).toBe(30);
    for (const d of DISTRICTS) {
      expect(d.footWeekday).toBeGreaterThan(0);
      expect(d.rentPerPy).toBeGreaterThan(0);
      for (const b of BIZ_ORDER) expect(d.fit[b]).toBeGreaterThan(0);
    }
  });

  it('주소 키워드로 상권을 찾는다', () => {
    expect(matchAddress('서울 성동구 연무장길 일대')[0]?.district.id).toBe('seongsu');
    expect(matchAddress('마포구 포은로 망원동')[0]?.district.id).toBe('mangwon');
    expect(matchAddress('영등포구 국제금융로 여의도역')[0]?.district.id).toBe('yeouido');
    expect(matchAddress('화성시 어딘가')).toEqual([]);
  });
});

describe('배치 생성', () => {
  it('모든 업종의 표본 설계안이 겹침 없이 동선이 이어진다', () => {
    for (const biz of BIZ_ORDER) {
      for (const f of [0, 57, 99, 133, 250, 301, 388, 444, 499]) {
        const layout = generateLayout(biz, 15, 1.25, sampleGenes(f, 7, biz));
        expect(noOverlap(layout), `${biz} f${f} overlap`).toBe(true);
        const nav = buildNav(layout, BIZ[biz]);
        expect(nav.ok, `${biz} f${f} nav`).toBe(true);
        expect(nav.tables.every((t) => t.reachable)).toBe(true);
        for (const fx of layout.fixtures) expect(canPlace(layout, fx, fx.id)).toBe(true);
      }
    }
  });

  it('좁은 가게(8평)와 넓은 가게(30평)에서도 배치가 나온다', () => {
    for (const biz of BIZ_ORDER) {
      for (const area of [8, 30]) {
        const layout = generateLayout(biz, area, 1.25, noviceGenes());
        expect(noOverlap(layout)).toBe(true);
        expect(buildNav(layout, BIZ[biz]).ok, `${biz} ${area}평`).toBe(true);
      }
    }
  });

  it('좌석 밀도가 높을수록 좌석이 많다', () => {
    const lo = buildNav(generateLayout('cafe', 15, 1.25, sampleGenes(5, 7, 'cafe')), BIZ.cafe).m.seats;
    const hi = buildNav(generateLayout('cafe', 15, 1.25, sampleGenes(95, 7, 'cafe')), BIZ.cafe).m.seats;
    expect(hi).toBeGreaterThan(lo);
  });

  it('같은 유전자는 같은 배치를 만든다', () => {
    const a = generateLayout('bakery', 15, 1.25, sampleGenes(211, 3, 'bakery'));
    const b = generateLayout('bakery', 15, 1.25, sampleGenes(211, 3, 'bakery'));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('피크 시뮬레이션', () => {
  const layout = generateLayout('cafe', 15, 1.25, noviceGenes());
  const nav = buildNav(layout, BIZ.cafe);
  const base = { nav, bp: BIZ.cafe, staff: 2, lambda: 1.4, dineIn: 0.5, seed: 99, seatMode: 'real' as const };

  it('같은 시드면 결과가 같다', () => {
    expect(simulatePeak(base)).toEqual(simulatePeak(base));
  });

  it('화면 재생 모드와 계산 전용 모드의 결과가 같다', () => {
    for (const biz of BIZ_ORDER) {
      const bp = BIZ[biz];
      const nv = buildNav(generateLayout(biz, 15, 1.25, sampleGenes(140, 5, biz)), bp);
      const lam = biz === 'wine' ? 0.25 : biz === 'popup' ? 3 : 1.6;
      const o = { nav: nv, bp, staff: 2, lambda: lam, dineIn: bp.dineIn, seed: 5, seatMode: 'real' as const };
      const headless = new PeakSim(o).run();
      const vis = new PeakSim({ ...o, visual: true });
      // 화면처럼 조금씩 전진시킨다
      for (let t = 0.25; t < bp.flowP.warmup + bp.flowP.window; t += 0.25) vis.advance(t);
      vis.advance(bp.flowP.warmup + bp.flowP.window);
      const got = vis.stats();
      // 사건 순서·건수는 완전히 같아야 하고, 시간 적분값은 더하는 순서 차이(부동소수점)만 허용한다
      for (const k of ['arrivals', 'served', 'lost', 'lostQueue', 'lostDoor', 'lostSeat', 'lostRenege', 'lostCrowd', 'peakQueue', 'peakPickup', 'holdSec'] as const) expect(got[k], `${biz} ${k}`).toBe(headless[k]);
      for (const k of Object.keys(headless) as Array<keyof typeof headless>) expect(Math.abs(got[k] - headless[k]), `${biz} ${k}`).toBeLessThan(1e-7 * (1 + Math.abs(headless[k])));
    }
  });

  it('손님 수가 보존된다: 도착 = 처리 + 이탈 + 아직 안에 있는 손님', () => {
    const sim = new PeakSim({ ...base, warmup: 0, window: 1200, seatMode: 'unlimited' });
    sim.advance(1200);
    let inside = 0;
    for (const a of sim.agents.values()) if (!a.lost && a.state < 7) inside += a.g;
    expect(sim.arrivedPax).toBe(sim.donePax + sim.lostPax + inside);
  });

  it('유입이 처리 능력을 넘으면 이탈이 생긴다', () => {
    const calm = simulatePeak({ ...base, lambda: 0.5 });
    const jam = simulatePeak({ ...base, lambda: 4 });
    expect(calm.lost).toBeLessThanOrEqual(1);
    expect(jam.lost).toBeGreaterThan(10);
    expect(jam.waitQ).toBeGreaterThan(calm.waitQ);
  });

  it('인력이 늘면 처리량이 늘어난다', () => {
    const a = buildCurve(nav, BIZ.cafe, 1, [1, 2, 3], 2, 3, 0.5);
    const b = buildCurve(nav, BIZ.cafe, 3, [1, 2, 3], 2, 3, 0.5);
    expect(b.cap).toBeGreaterThan(a.cap);
  });

  it('응답 곡선의 전환율은 유입이 늘수록 내려간다', () => {
    const c = buildCurve(nav, BIZ.cafe, 2, [0.5, 1, 1.5, 2, 3, 4], 2, 3, 0.5);
    for (let i = 1; i < c.lam.length; i++) expect(c.served[i]! / c.lam[i]!).toBeLessThanOrEqual(c.served[i - 1]! / c.lam[i - 1]! + 1e-6);
    expect(curveServed(c, 0.25)).toBeCloseTo((0.25 * c.served[0]!) / c.lam[0]!, 5);
    expect(curveServed(c, 99)).toBeCloseTo(c.served[c.served.length - 1]!, 5);
  });
});

describe('위기 시나리오', () => {
  it('20개가 있고, 발생 전에는 영향이 없다', () => {
    expect(SCENARIOS.length).toBe(20);
    expect(N_SCN).toBe(20);
    const ops = opsOfGenes(noviceGenes());
    const fx = newFx();
    for (const s of SCENARIOS) {
      shockAt(s.idx, 10, 1.3, 9, ops, fx);
      expect(fx.demand).toBe(1);
      expect(fx.costMain).toBe(1);
      expect(s.onsets.length).toBeGreaterThan(0);
      for (const o of s.onsets) expect(o).toBeLessThanOrEqual(30);
    }
  });

  it('강도가 셀수록 충격이 크다', () => {
    const ops = opsOfGenes(noviceGenes());
    const a = { ...shockAt(6, 5, INTENSITY[0], 8, ops, newFx()) };
    const b = { ...shockAt(6, 5, INTENSITY[2], 8, ops, newFx()) };
    expect(b.demand).toBeLessThan(a.demand);
    const c = { ...shockAt(4, 5, INTENSITY[0], 8, ops, newFx()) };
    const d = { ...shockAt(4, 5, INTENSITY[2], 8, ops, newFx()) };
    expect(d.costMain).toBeGreaterThan(c.costMain);
  });
});

describe('재무', () => {
  const sc = makeSiteCtx(site());
  const fam = buildFamily(sc, 160, 11);
  const phases = [{ from: 1, shop: fam.prop.shop, ops: fam.prop.ops, cost: 0 }];

  it('투자 항목의 합이 총투자와 같다', () => {
    const c = fam.prop.shop.funding(fam.prop.ops.interior).capex;
    expect(c.deposit + c.premium + c.interior + c.equip + c.furniture + c.opening).toBeCloseTo(c.total, 6);
    expect(c.sunk).toBeCloseTo(c.total - c.deposit, 6);
  });

  it('월 순익 = 매출 − 모든 비용, 누적 = 순익의 합 − 매몰 투자', () => {
    const p = project(sc, phases, null, true);
    const rows = p.rows!;
    expect(rows.length).toBeGreaterThan(0);
    let cum = -p.funding.capex.sunk;
    for (const r of rows) {
      expect(r.revenue - r.cogs - r.labor - r.rent - r.util - r.fees - r.vat - r.interest - r.owner - r.oneTime).toBeCloseTo(r.net, 6);
      cum += r.net;
      if (r.t < rows.length || p.collapseMonth === 0) expect(r.cum).toBeCloseTo(cum, 4);
      expect(r.pax).toBeGreaterThanOrEqual(0);
      expect(r.pax).toBeLessThanOrEqual(r.pot * 1.0001 + 1e-6);
    }
  });

  it('수요 충격은 매출을, 원가 충격은 원가율을 움직인다', () => {
    const calm = project(sc, phases, null, true).rows!;
    const comp = project(sc, phases, { scn: 6, onset: 6, intensity: 1.3 }, true).rows!;
    const bean = project(sc, phases, { scn: 4, onset: 6, intensity: 1.3 }, true).rows!;
    expect(comp[4]!.revenue).toBeCloseTo(calm[4]!.revenue, 6);
    expect(comp[10]!.revenue).toBeLessThan(calm[10]!.revenue);
    expect(bean[10]!.cogs / bean[10]!.revenue).toBeGreaterThan(calm[10]!.cogs / calm[10]!.revenue);
  });

  it('예산이 턱없이 모자라면 개업할 수 없다', () => {
    const poor = makeSiteCtx(site('cafe', 'gangnam', 20, 3000));
    const f = buildFamily(poor, 10, 11);
    const p = project(poor, [{ from: 1, shop: f.raw.shop, ops: f.raw.ops, cost: 0 }], null);
    expect(p.funding.feasible).toBe(false);
    expect(p.status).toBe(0);
  });

  it('같은 입력이면 같은 투영이 나온다', () => {
    const a = project(sc, phases, { scn: 12, onset: 12, intensity: 1.15 });
    const b = project(sc, phases, { scn: 12, onset: 12, intensity: 1.15 });
    expect(a).toEqual(b);
  });
});

describe('에이전트', () => {
  const sc = makeSiteCtx(site());
  const fam = buildFamily(sc, 310, 11);

  it('행동은 범위를 벗어나지 않는다', () => {
    const lab = new Lab(sc, curveSeed(11));
    const st: State = { shop: fam.prop.shop, ops: { staff: 1, price: 2, ingredient: 0, interior: 2, hours: 2, delivery: true }, layoutActs: 0 };
    expect(applyAction(lab, st, 'price+')).toBeNull();
    expect(applyAction(lab, st, 'ingr-')).toBeNull();
    expect(applyAction(lab, st, 'interior+')).toBeNull();
    expect(applyAction(lab, st, 'staff-')).toBeNull();
    expect(applyAction(lab, st, 'hours+')).toBeNull();
    expect(applyAction(lab, st, 'delivery')).toBeNull();
    expect(applyAction(lab, st, 'staff+')?.st.ops.staff).toBe(2);
    expect(ACTIONS.length).toBe(13);
  });

  it('대응한 결과는 손 놓고 있는 것보다 나쁘지 않다', () => {
    for (const s of [2, 6, 12, 19]) {
      const c = runCell(fam.lab, fam.raw, fam.prop, s);
      const plain = worstOnset(fam.lab, fam.prop, [], s, INTENSITY[2]);
      expect(c.after.score).toBeGreaterThanOrEqual(plain.proj.score - 1e-6);
      expect(c.acts.length).toBeLessThanOrEqual(3);
    }
  });

  it('파산 에이전트는 가장 아픈 시점을 고른다', () => {
    const w = worstOnset(fam.lab, fam.raw, [], 13, 1.3);
    for (const onset of SCENARIOS[13]!.onsets) {
      const p = project(sc, [{ from: 1, shop: fam.raw.shop, ops: fam.raw.ops, cost: 0 }], { scn: 13, onset, intensity: 1.3 });
      expect(w.proj.score).toBeLessThanOrEqual(p.score + 1e-6);
    }
  });
});

describe('스윕', () => {
  const s = site();

  it('구간을 나눠 돌려도 한 번에 돌린 것과 같다', () => {
    const whole = runRange(s, 5, 20, 24);
    const res = newResult(500, 5);
    mergeChunk(res, runRange(s, 5, 20, 22));
    mergeChunk(res, runRange(s, 5, 22, 24));
    const ref = newResult(500, 5);
    mergeChunk(ref, whole);
    expect(Array.from(res.u8)).toEqual(Array.from(ref.u8));
    expect(Array.from(res.f32)).toEqual(Array.from(ref.f32));
    expect(res.nDone).toBe(4);
    const st = statsOf(res);
    expect(st.cells).toBe(4 * 20);
    expect(st.survA + st.margA + st.collA).toBe(st.cells);
    expect(st.survB + st.margB + st.collB).toBe(st.cells);
    const rank = rankFamilies(res);
    expect(rank.length).toBe(4);
    expect(rank[0]!.surv).toBeGreaterThanOrEqual(rank[3]!.surv);
  });

  it('셀 상세는 스윕 요약과 일치한다', () => {
    const res = newResult(500, 5);
    mergeChunk(res, runRange(s, 5, 20, 21));
    const d = inspectCell(s, 5, 20, 6);
    const i = 6 * 500 + 20;
    expect(d.before.status).toBe(cellU(res, i, CU.statusB));
    expect(d.after.status).toBe(cellU(res, i, CU.statusA));
    expect(d.after.cum36).toBeCloseTo(cellF(res, i, CF.cumA), 0);
    expect(d.before.rows!.length).toBeGreaterThan(0);
    expect(d.after.rows!.length).toBeGreaterThan(0);
  });

  it('직접 고친 설계도 20개 위기로 평가할 수 있다', () => {
    const sc = makeSiteCtx(s);
    const fam = buildFamily(sc, 20, 5);
    const ev = evaluateDesign(s, { arch: 0, name: 't', layout: fam.prop.shop.layout, ops: fam.prop.ops }, 5);
    expect(ev.cells.length).toBe(20);
    expect(ev.survA).toBeGreaterThanOrEqual(ev.survB);
  });
});

describe('검증 16항', () => {
  it('항목이 16개이고 제안 설계는 구조 검사를 통과한다', () => {
    for (const biz of BIZ_ORDER) {
      const st = site(biz);
      const sc = makeSiteCtx(st);
      const fam = buildFamily(sc, 150, 5);
      const rep = verifyDesign(st, { arch: 1, name: 't', layout: fam.prop.shop.layout, ops: fam.prop.ops }, 5);
      expect(rep.checks.length).toBe(16);
      expect(rep.total).toBe(16);
      for (const id of ['route-in', 'route-out', 'reach', 'overlap', 'repro']) expect(rep.checks.find((c) => c.id === id)?.pass, `${biz} ${id}`).toBe(true);
    }
  });

  it('동선을 막으면 잡아낸다', () => {
    const st = site();
    const layout = generateLayout('cafe', 15, 1.25, noviceGenes());
    const pos = layout.fixtures.find((f) => f.kind === 'pos')!;
    // 주문대 정면을 화분으로 틀어막는다
    const blocked: Layout = { plate: layout.plate, fixtures: [...layout.fixtures.filter((f) => FIX[f.kind].seats === 0 && f.kind !== 'display')] };
    for (let x = 0.3; x < layout.plate.W; x += 0.6) blocked.fixtures.push({ id: `wall-${x}`, kind: 'plant', x, z: pos.z + 1.5, rot: 0 });
    const rep = verifyDesign(st, { arch: 0, name: 't', layout: blocked, ops: opsOfGenes(noviceGenes()) }, 5);
    expect(rep.checks.find((c) => c.id === 'route-in')?.pass).toBe(false);
    expect(new Shop(makeSiteCtx(st), blocked, 1).nav.ok).toBe(false);
  });
});

describe('최적안 검증 게이트', () => {
  it('검증을 모두 통과한 첫 설계를 고르고, 없으면 통과 수가 가장 많은 설계를 고른다', () => {
    const v = (f: number, passed: number): { f: number; passed: number; total: number; fails: string[] } => ({ f, passed, total: 16, fails: [] });
    expect(pickVetted([v(7, 14), v(3, 16), v(9, 16)])).toBe(3);
    expect(pickVetted([v(7, 14), v(3, 15), v(9, 15)])).toBe(3);
    expect(pickVetted([])).toBe(-1);
  });

  it('vetFamily는 같은 제안안을 verifyDesign에 올린 결과와 같다', () => {
    const here = site();
    const d = inspectCell(here, 11, 142, 0);
    const direct = verifyDesign(here, d.prop, 11);
    const vet = vetFamily(here, 11, 142);
    expect(vet.total).toBe(16);
    expect(vet.passed).toBe(direct.passed);
    expect(vet.fails).toEqual(direct.checks.filter((c) => !c.pass).map((c) => c.id));
  });
});
