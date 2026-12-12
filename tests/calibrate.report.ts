// 보정 리포트: 상권 × 업종 몇 곳에 설계안 일부를 돌려 생존율·매출·소요 시간을 본다.
//   npm run calibrate            → 콘솔 대신 CALIBRATE_OUT(기본 ./calibrate.txt)에 적는다
import { appendFileSync, writeFileSync } from 'node:fs';
import { test } from 'vitest';
import { ACTIONS, PREOPS } from '../src/engine/agents';
import { CAUSES, makeSiteCtx, project, standardPeak } from '../src/engine/finance';
import { DISTRICT_BY_ID } from '../src/engine/districts';
import { PERF } from '../src/engine/peak';
import { SCENARIOS } from '../src/engine/scenarios';
import { CF, CF_N, CU, CU_N, FM, FM_N, buildFamily, newChunk, runFamilyInto } from '../src/engine/sweep';
import type { BizType, Site } from '../src/engine/types';

const OUT = process.env.CALIBRATE_OUT ?? 'calibrate.txt';
writeFileSync(OUT, '');
const log = (s: string): void => appendFileSync(OUT, s + '\n');
const pct = (a: number, b: number): string => (b > 0 ? ((100 * a) / b).toFixed(0).padStart(3) + '%' : '  - ');
const f0 = (n: number): string => n.toFixed(0);

const CASES: Array<[string, BizType, number, number]> = (process.env.CASES
  ? process.env.CASES.split(';').map((c) => {
      const [d, b, a, bud] = c.split(',');
      return [d!, b as BizType, Number(a), Number(bud)] as [string, BizType, number, number];
    })
  : [
      ['seongsu', 'cafe', 15, 20000],
      ['seongsu', 'popup', 15, 20000],
      ['yeouido', 'cafe', 12, 15000],
      ['mangwon', 'bakery', 15, 20000],
      ['hannam', 'wine', 18, 25000],
      ['suyu', 'cafe', 12, 10000],
      ['sillim', 'bakery', 15, 15000],
      ['euljiro', 'wine', 15, 18000],
    ]);
const STEP = Number(process.env.STEP ?? 10);

test('calibrate', () => {
  for (const [did, biz, areaPy, budget] of CASES) {
    const site: Site = { district: DISTRICT_BY_ID[did]!, biz, areaPy, budget, aspect: 1.25, ownerDraw: 250, loanRate: 0.055, startMonth: 2 };
    const sc = makeSiteCtx(site);
    const fams: number[] = [];
    for (let f = 0; f < 500; f += STEP) fams.push(f + (Math.floor(f / STEP) % STEP));
    const ch = newChunk(0, fams.length);
    PERF.curves = 0;
    PERF.runs = 0;
    PERF.ms = 0;
    const t0 = performance.now();
    fams.forEach((f, k) => runFamilyInto(sc, Math.min(499, f), 20261212, ch, k));
    const ms = performance.now() - t0;
    const n = fams.length;
    const S = SCENARIOS.length;
    let sB = 0, sA = 0, mB = 0, mA = 0, resc = 0, worse = 0;
    const byS = SCENARIOS.map(() => ({ b: 0, a: 0, ma: 0 }));
    const causeB = CAUSES.map(() => 0);
    const causeA = CAUSES.map(() => 0);
    const actN = ACTIONS.map(() => 0);
    const preN = PREOPS.map(() => 0);
    let revB = 0, revA = 0, netBase = 0, cumBase = 0;
    for (let k = 0; k < n; k++) {
      for (let s = 0; s < S; s++) {
        const at = k * S + s;
        const b = ch.u8[at * CU_N + CU.statusB]!;
        const a = ch.u8[at * CU_N + CU.statusA]!;
        if (b === 2) { sB++; byS[s]!.b++; }
        if (b === 1) mB++;
        if (a === 2) { sA++; byS[s]!.a++; }
        if (a === 1) { mA++; byS[s]!.ma++; }
        if (b === 0 && a > 0) resc++;
        if (b > 0 && a === 0) worse++;
        if (b < 2) causeB[ch.u8[at * CU_N + CU.causeB]!]!++;
        if (a < 2) causeA[ch.u8[at * CU_N + CU.causeA]!]!++;
        ACTIONS.forEach((_, i) => { if (ch.acts[at]! & (1 << i)) actN[i]!++; });
      }
      revB += ch.f32[k * S * CF_N + CF.revB]!;
      revA += ch.f32[k * S * CF_N + CF.revA]!;
      netBase += ch.f32[k * S * CF_N + CF.netA]!;
      cumBase += ch.f32[k * S * CF_N + CF.cumA]!;
      PREOPS.forEach((_, i) => { if (ch.fam[k * FM_N + FM.preOps]! & (1 << i)) preN[i]!++; });
    }
    const N = n * S;
    const sp = standardPeak(sc, { staff: 2, price: 1, ingredient: 1, interior: 1, hours: 1, delivery: false });
    log(`\n===== ${site.district.name} · ${biz} · ${areaPy}평 · 예산 ${budget}만 — ${n} families, ${ms.toFixed(0)}ms (${(ms / n).toFixed(0)}ms/family)`);
    log(`perf: curves ${PERF.curves} (${(PERF.curves / n).toFixed(1)}/family) runs ${PERF.runs} DES ${PERF.ms.toFixed(0)}ms (${((100 * PERF.ms) / ms).toFixed(0)}%) · ${(PERF.ms / Math.max(1, PERF.runs)).toFixed(2)}ms/run`);
    log(`표준 피크 ${sp.lambda.toFixed(2)}명/분 (${sp.weekend ? '주말' : '평일'} ${sp.hour}시) · 평일 잠재 ${f0(Array.from(sc.base[0]).reduce((x, y) => x + y, 0))}명/일(24h) 주말 ${f0(Array.from(sc.base[1]).reduce((x, y) => x + y, 0))}`);
    log(`생존 Before ${pct(sB, N)} (위태 ${pct(mB, N)})  →  After ${pct(sA, N)} (위태 ${pct(mA, N)})   구조 ${pct(resc, N)}  악화 ${pct(worse, N)}`);
    log(`기준 시나리오 평균: 월매출 B ${f0(revB / n)} / A ${f0(revA / n)}만 · A 월순익(최근12M) ${f0(netBase / n)}만 · A 36M 누적 ${f0(cumBase / n)}만`);
    log('위기별 생존(B→A, A위태): ' + SCENARIOS.map((s, i) => `${s.short} ${pct(byS[i]!.b, n)}→${pct(byS[i]!.a, n)}(${pct(byS[i]!.ma, n)})`).join(' | '));
    log('부담 요인 B: ' + CAUSES.map((c, i) => `${c} ${causeB[i]}`).join(', '));
    log('부담 요인 A: ' + CAUSES.map((c, i) => `${c} ${causeA[i]}`).join(', '));
    log('대응 행동: ' + ACTIONS.map((a, i) => `${a.id} ${actN[i]}`).join(', '));
    log('개업 전 수정: ' + PREOPS.map((a, i) => `${a.id} ${preN[i]}`).join(', '));
    // 대표 설계 3개의 기준 시나리오 손익
    for (const f of [40, 250, 460]) {
      const fam = buildFamily(sc, f, 20261212);
      for (const [tag, st] of [['B', fam.raw], ['A', fam.prop]] as const) {
        const p = project(sc, [{ from: 1, shop: st.shop, ops: st.ops, cost: 0 }], null, true);
        const r = p.rows ?? [];
        const yr = (a: number, b: number, key: 'revenue' | 'net' | 'cogs' | 'labor' | 'rent' | 'pax' | 'flowLoss' | 'seatLoss' | 'pot' | 'wait' | 'rep'): number => {
          const sl = r.filter((x) => x.t >= a && x.t <= b);
          return sl.length ? sl.reduce((q, x) => q + x[key], 0) / sl.length : 0;
        };
        log(`  f${f}${tag} seats ${st.shop.units} staff ${st.ops.staff} p${st.ops.price}i${st.ops.ingredient}n${st.ops.interior}h${st.ops.hours}${st.ops.delivery ? 'D' : ''} capex ${f0(p.funding.capex.total)} loan ${f0(p.funding.loan)} res ${f0(p.funding.reserve)} | st ${p.status} col ${p.collapseMonth} bep ${p.bep} cum ${f0(p.cum36)} | Y1 rev ${f0(yr(1, 12, 'revenue'))} net ${f0(yr(1, 12, 'net'))} · Y3 rev ${f0(yr(25, 36, 'revenue'))} net ${f0(yr(25, 36, 'net'))} cogs ${f0(yr(25, 36, 'cogs'))} labor ${f0(yr(25, 36, 'labor'))} rent ${f0(yr(25, 36, 'rent'))} pax ${f0(yr(25, 36, 'pax'))} pot ${f0(yr(25, 36, 'pot'))} flowLoss ${f0(yr(25, 36, 'flowLoss'))} seatLoss ${f0(yr(25, 36, 'seatLoss'))} xwait ${f0(yr(25, 36, 'wait'))} rep ${yr(25, 36, 'rep').toFixed(2)} | pre ${fam.preOps.join(',')}`);
      }
    }
  }
});
