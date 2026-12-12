// 탭 3 — 상권 연결 · 수익. 이 자리의 상권 조건이 설계안의 36개월 손익으로 어떻게 이어지는지 본다.
import { useMemo } from 'react';
import { BIZ, BIZ_ORDER, FM, HORIZON, SCENARIOS, famV, makeSiteCtx, recommendBiz, scenarioName, standardPeak } from '../engine';
import type { DistrictProfile, MonthRow } from '../engine';
import { hourLabel, int, num, pad, pct, won, wonShort } from '../lib/format';
import { runNo, useApp } from '../state/store';
import { C, FragmentRow, Legend, LineChart, StackBar } from './charts';
import type { Mark, Series } from './charts';
import { StatusTag, designCode, unitName, useTableToggle } from './common';

const PROFILE_NAME: Record<DistrictProfile, string> = {
  office: '오피스 상권',
  trendy: '트렌드 상권',
  residential: '주거 배후 상권',
  night: '야간 상권',
  tourist: '관광 상권',
  campus: '대학가 상권',
};

const X_TICKS = [0, 6, 12, 18, 24, 30, 36];
const monthLabel = (i: number): string => (i === 0 ? '개업' : `${i}개월`);

function avgRows(rows: MonthRow[]): Record<'revenue' | 'delivery' | 'cogs' | 'labor' | 'rent' | 'util' | 'fees' | 'vat' | 'interest' | 'owner' | 'oneTime' | 'net' | 'pax', number> | null {
  if (rows.length === 0) return null;
  const keys = ['revenue', 'delivery', 'cogs', 'labor', 'rent', 'util', 'fees', 'vat', 'interest', 'owner', 'oneTime', 'net', 'pax'] as const;
  const out = Object.fromEntries(keys.map((k) => [k, 0])) as Record<(typeof keys)[number], number>;
  for (const r of rows) for (const k of keys) out[k] += r[k];
  for (const k of keys) out[k] /= rows.length;
  return out;
}

export function DistrictTab() {
  const site = useApp((s) => s.site);
  const detail = useApp((s) => s.detail);
  const fan = useApp((s) => s.fan);
  const sweep = useApp((s) => s.sweep);
  const scout = useApp((s) => s.scout);
  const sel = useApp((s) => s.sel);
  const workDirty = useApp((s) => s.workDirty);
  const act = useApp.getState;
  const [hourTable, hourToggle] = useTableToggle();

  const d = site.district;
  const bp = BIZ[site.biz];
  const sc = useMemo(() => makeSiteCtx(site), [site]);
  const scn = SCENARIOS[sel.scn]!;
  const ops = detail?.prop.ops;
  const peak = useMemo(() => (ops ? standardPeak(sc, ops) : null), [sc, ops]);
  const hours = ops ? bp.hoursOpt[ops.hours]! : bp.hoursOpt[0]!;

  // ── 시간대별 잠재 유입
  const hourSeries: Series[] = useMemo(
    () => [
      { key: 'wd', name: '평일', color: C.after, values: Array.from(sc.base[0]) },
      { key: 'we', name: '주말', color: C.orange, values: Array.from(sc.base[1]) },
    ],
    [sc],
  );
  const hourBands = useMemo(() => {
    const [o, c] = hours;
    return c <= 24 ? [{ x0: o, x1: Math.min(23, c) }] : [{ x0: o, x1: 23 }, { x0: 0, x1: c - 24 }];
  }, [hours]);

  // ── 36개월 부채꼴: 위기 20종
  const fanSeries = useMemo<Series[]>(() => {
    if (!fan) return [];
    const H = HORIZON;
    const line = (arr: Float32Array, s: number, start: number): Array<number | null> => {
      const out: Array<number | null> = [start];
      for (let t = 0; t < H; t++) {
        const v = arr[s * H + t]!;
        out.push(Number.isNaN(v) ? null : v);
      }
      return out;
    };
    const out: Series[] = [];
    SCENARIOS.forEach((s, i) => {
      if (i === sel.scn) return;
      out.push({ key: `s${i}`, name: `${s.code} ${scenarioName(s, bp)}`, color: C.calm, values: line(fan.cumA, i, fan.startA), muted: true });
    });
    out.push({ key: 'before', name: '원안', color: C.before, values: line(fan.cumB, sel.scn, fan.startB), dash: true, end: true, note: scn.code });
    out.push({ key: 'after', name: '제안안', color: C.after, values: line(fan.cumA, sel.scn, fan.startA), width: 2.5, end: true, note: scn.code });
    return out;
  }, [fan, sel.scn, bp, scn.code]);

  const fanMarks = useMemo<Mark[]>(() => {
    if (!detail) return [];
    const out: Mark[] = [];
    if (sel.scn !== 0) out.push({ x: detail.atkA.onset, label: `${scn.short} 발생` });
    const rowsA = detail.after.rows ?? [];
    if (detail.after.bep > 0) {
      const r = rowsA[detail.after.bep - 1];
      if (r) out.push({ x: detail.after.bep, y: r.cum, label: `손익분기 ${detail.after.bep}개월`, color: C.after });
    }
    if (detail.before.collapseMonth > 0) {
      const rb = (detail.before.rows ?? [])[detail.before.collapseMonth - 1];
      if (rb) out.push({ x: detail.before.collapseMonth, y: rb.cum, label: `원안 폐업 ${detail.before.collapseMonth}개월`, color: C.crit });
    }
    return out;
  }, [detail, sel.scn, scn.short]);

  const avg = useMemo(() => (detail ? avgRows(detail.after.rows ?? []) : null), [detail]);
  const fund = detail?.after.funding;
  const capex = fund?.capex;
  const capexRows = capex
    ? [
        { k: '보증금 (돌려받는 돈)', v: capex.deposit },
        { k: '권리금', v: capex.premium },
        { k: '인테리어', v: capex.interior },
        { k: '설비·기기', v: capex.equip },
        { k: '가구·집기', v: capex.furniture },
        { k: '개업 준비', v: capex.opening },
      ].sort((a, b) => b.v - a.v)
    : [];
  const capexMax = capexRows.reduce((m, r) => Math.max(m, r.v), 1);

  const rec = scout.phase === 'done' ? recommendBiz(scout.rows) : null;
  const top = sweep.ranks.slice(0, 10);
  const result = sweep.result;
  const selRank = sweep.ranks.findIndex((r) => r.f === sel.f);

  const pl = avg
    ? [
        { k: '원가 (재료·폐기)', v: avg.cogs },
        { k: '인건비 (점주 근무분 제외)', v: avg.labor },
        { k: '임대료·관리비', v: avg.rent },
        { k: '공과금', v: avg.util },
        { k: '수수료·소모품·기타', v: avg.fees },
        { k: '세금 (부가세·소득세)', v: avg.vat },
        { k: '대출 이자', v: avg.interest },
        { k: '점주 생활비', v: avg.owner },
        ...(avg.oneTime > 0.5 ? [{ k: '일회성 비용', v: avg.oneTime }] : []),
      ]
    : [];

  return (
    <div className="grid3">
      {/* ── 머리: 지금 보는 가게 */}
      <div className="c12" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontWeight: 700, fontSize: 14 }}>
          STORE RUN #{pad(runNo(sel.f, sel.scn), 5)}
        </span>
        <span>
          {designCode(sel.f)} {detail?.prop.name ?? ''} ×
        </span>
        <select className="inp" style={{ width: 'auto', padding: '3px 6px', fontSize: 13 }} value={sel.scn} onChange={(e) => act().select(sel.f, Number(e.target.value))} aria-label="위기 상황">
          {SCENARIOS.map((s, i) => (
            <option key={s.code} value={i}>
              {s.code} {scenarioName(s, bp)}
            </option>
          ))}
        </select>
        {detail ? (
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <span className="sub">원안</span> <StatusTag s={detail.before.status} month={detail.before.collapseMonth} />
            <span className="sub">→ 제안안</span> <StatusTag s={detail.after.status} month={detail.after.collapseMonth} />
          </span>
        ) : (
          <span className="spin" />
        )}
        <span style={{ flex: 1 }} />
        {workDirty ? <span className="sub">3D에서 직접 고친 수정안은 이 화면에 반영되지 않습니다(제안안 기준).</span> : null}
      </div>

      <div className="c12 tiles">
        <div className="tile accent">
          <div className="cap">손익분기 (BEP)</div>
          <div className="big">{detail ? (detail.after.bep > 0 ? `${detail.after.bep}` : '미도달') : '—'}{detail && detail.after.bep > 0 ? <small>개월째</small> : null}</div>
          <div className="foot">원안 {detail ? (detail.before.bep > 0 ? `${detail.before.bep}개월째` : '미도달') : '—'} · 누적 손익이 0을 넘는 달</div>
        </div>
        <div className="tile">
          <div className="cap">36개월 누적 손익</div>
          <div className="big">{detail ? wonShort(detail.after.cum36, true) : '—'}</div>
          <div className="foot">원안 {detail ? wonShort(detail.before.cum36, true) : '—'} · 초기 매몰 투자 차감 후</div>
        </div>
        <div className="tile">
          <div className="cap">36개월 ROI</div>
          <div className="big">{detail && capex && capex.sunk > 0 ? pct(detail.after.cum36 / capex.sunk) : '—'}</div>
          <div className="foot">누적 손익 ÷ 매몰 투자 {capex ? wonShort(capex.sunk) : '—'}</div>
        </div>
        <div className="tile">
          <div className="cap">월평균 순익 (마지막 12개월)</div>
          <div className="big">{detail ? wonShort(detail.after.avgNet12, true) : '—'}</div>
          <div className="foot">점주 생활비 월 {int(site.ownerDraw)}만 원을 뺀 뒤</div>
        </div>
      </div>

      {/* ── 상권 */}
      <section className="sheet c5">
        <div className="sheet-head">
          <h3>{d.name}</h3>
          <span className="code">DISTRICT</span>
          <span className="sp" />
          <span className="note">
            {d.gu} · {d.kind} · {PROFILE_NAME[d.profile]}
          </span>
        </div>
        <div className="sheet-body">
          <div className="stat-row">
            <div>
              <div className="cap">평일 통행</div>
              <div className="v">
                {int(d.footWeekday)}
                <small>명/일</small>
              </div>
            </div>
            <div>
              <div className="cap">주말 통행</div>
              <div className="v">
                {int(d.footWeekend)}
                <small>명/일</small>
              </div>
            </div>
            <div>
              <div className="cap">임대료</div>
              <div className="v">
                {num(d.rentPerPy, 1)}
                <small>만/평·월</small>
              </div>
            </div>
            <div>
              <div className="cap">동종 {bp.name}</div>
              <div className="v">
                {int(d.comp[site.biz])}
                <small>곳</small>
              </div>
            </div>
          </div>
          <p style={{ margin: '10px 0', fontSize: 12.5 }}>{d.note}</p>
          <dl className="kv">
            <FragmentRow k="이 면적의 월 임대료" v={won(sc.rent)} />
            <FragmentRow k="권리금 (평당)" v={`${int(d.premiumPerPy)}만`} />
            <FragmentRow k={`${bp.name} 업종 적합도`} v={`×${num(d.fit[site.biz], 2)}`} />
            <FragmentRow k="가격 민감도" v={`×${num(d.priceSens, 2)}`} />
            <FragmentRow k="배후 거주 지수" v={num(d.residents, 2)} />
            <FragmentRow k="연 성장률" v={`${d.trend >= 0 ? '+' : '−'}${Math.abs(d.trend * 100).toFixed(1)}%`} />
            <FragmentRow k="월 고정비 (임대·공과·생활비·기타)" v={won(sc.fixedMonthly)} />
          </dl>
          <p className="sub" style={{ marginTop: 10, borderTop: '1px solid var(--rule)', paddingTop: 8 }}>
            ⚠ 이 카드의 숫자는 화면 시연용 <b>샘플(가정치)</b>입니다. 실제 통계가 아니므로, 서울 열린데이터광장 상권분석서비스 등에서 확인한 값과 본인 견적으로 바꿔 넣어야 실제 판단에 쓸 수 있습니다.
          </p>
        </div>
      </section>

      <section className="sheet c7">
        <div className="sheet-head">
          <h3>시간대별 잠재 유입</h3>
          <span className="code">명/시</span>
          <span className="sp" />
          <Legend items={[{ name: '평일', color: C.after }, { name: '주말', color: C.orange }]} />
          {hourToggle}
        </div>
        <div className="sheet-body">
          {hourTable ? (
            <div style={{ maxHeight: 250, overflow: 'auto' }}>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>시간</th>
                    <th>평일 (명/시)</th>
                    <th>주말 (명/시)</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: 24 }, (_, h) => (
                    <tr key={h}>
                      <td>{hourLabel(h)}</td>
                      <td>{num(sc.base[0][h]!, 1)}</td>
                      <td>{num(sc.base[1][h]!, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <LineChart
              series={hourSeries}
              height={250}
              yFmt={(v) => num(v, 0)}
              xFmt={(i) => hourLabel(i)}
              xTicks={[0, 3, 6, 9, 12, 15, 18, 21, 23]}
              zero
              bands={hourBands}
              marks={peak ? [{ x: peak.hour, label: `피크 ${hourLabel(peak.hour)} · ${peak.weekend ? '주말' : '평일'}` }] : []}
              ariaLabel="시간대별 잠재 유입: 평일과 주말"
            />
          )}
          <p className="sub" style={{ marginTop: 6 }}>
            통행 인구 × 시간대 분포 × {bp.name} 방문 성향 × 경쟁 밀도. 옅은 띠는 영업시간({String(hours[0]).padStart(2, '0')}–{hours[1] > 24 ? `익일 ${String(hours[1] - 24).padStart(2, '0')}` : hours[1]}시)
            {peak ? `, 표준 피크 유입은 분당 ${num(peak.lambda)}명(가격·평판 반영)` : ''}.
          </p>
        </div>
      </section>

      {/* ── 수익 */}
      <section className="sheet c8">
        <div className="sheet-head">
          <h3>36개월 누적 손익 — 위기 20종</h3>
          <span className="code">ROI</span>
          <span className="sp" />
          <Legend
            items={[
              { name: `제안안 · ${scn.code}`, color: C.after },
              { name: `원안 · ${scn.code}`, color: C.before, dash: true },
              { name: '제안안 · 나머지 위기 19종', color: C.calm },
            ]}
          />
        </div>
        <div className="sheet-body">
          {fan && fan.f === sel.f ? (
            <LineChart
              series={fanSeries}
              height={300}
              yFmt={(v) => wonShort(v)}
              xFmt={monthLabel}
              xTicks={X_TICKS}
              zero
              marks={fanMarks}
              onPick={(key) => {
                if (key.startsWith('s')) act().select(sel.f, Number(key.slice(1)));
              }}
              ariaLabel="36개월 누적 손익: 위기 20종 각각의 제안안 곡선과 선택한 위기의 원안 곡선"
            />
          ) : (
            <div style={{ height: 300, display: 'grid', placeItems: 'center' }}>
              <span className="sub">
                <span className="spin" style={{ marginRight: 8, verticalAlign: -2 }} />
                위기 20종을 다시 돌려 곡선을 그리는 중…
              </span>
            </div>
          )}
          <p className="sub" style={{ marginTop: 6 }}>
            개업 시점은 매몰 투자만큼 마이너스에서 출발합니다. 옅은 선을 누르면 그 위기로 바뀝니다. 폐업한 가게의 선은 그 달에서 끊깁니다.
          </p>
        </div>
      </section>

      <section className="sheet c4">
        <div className="sheet-head">
          <h3>한 달 손익 구조</h3>
          <span className="sp" />
          <span className="note">운영 기간 평균 · 제안안</span>
        </div>
        <div className="sheet-body">
          {avg ? (
            <table className="tbl">
              <tbody>
                <tr>
                  <td className="txt" style={{ fontWeight: 650 }}>
                    매출{avg.delivery > 0.5 ? ` (배달 ${wonShort(avg.delivery)})` : ''}
                  </td>
                  <td className="barcell" style={{ width: '34%' }}>
                    <i className="inbar" style={{ width: '100%', background: 'var(--ink)' }} />
                  </td>
                  <td style={{ fontWeight: 700 }}>{wonShort(avg.revenue)}</td>
                </tr>
                {pl.map((r) => (
                  <tr key={r.k}>
                    <td className="txt">{r.k}</td>
                    <td className="barcell">
                      <i className="inbar" style={{ width: `${Math.min(100, (r.v / Math.max(1, avg.revenue)) * 100).toFixed(1)}%` }} />
                    </td>
                    <td title={`매출의 ${pct(r.v / Math.max(1, avg.revenue))}`}>{wonShort(r.v)}</td>
                  </tr>
                ))}
                <tr>
                  <td className="txt" style={{ fontWeight: 650 }}>
                    월 순익
                  </td>
                  <td />
                  <td style={{ fontWeight: 700 }} className={avg.net >= 0 ? 'delta-up' : 'delta-down'}>
                    {wonShort(avg.net, true)}
                  </td>
                </tr>
              </tbody>
            </table>
          ) : (
            <div className="sub">{detail ? '예산이 모자라 개업하지 못한 설계입니다.' : '불러오는 중…'}</div>
          )}
          {avg ? (
            <p className="sub" style={{ marginTop: 8 }}>
              월 이용객 {int(avg.pax)}명 · 막대는 매출 대비 비중.
            </p>
          ) : null}
        </div>
      </section>

      {/* ── 투자 */}
      <section className="sheet c5">
        <div className="sheet-head">
          <h3>초기 투자와 자금</h3>
          <span className="code">CAPEX</span>
          <span className="sp" />
          {fund ? <span className={`flow-flag ${fund.feasible ? 'ok' : 'bad'}`}>{fund.feasible ? '예산 안' : '자금 부족'}</span> : null}
        </div>
        <div className="sheet-body">
          {fund && capex ? (
            <>
              <StackBar
                segs={[
                  { key: 'sunk', name: '매몰 투자', value: capex.sunk, color: C.after },
                  { key: 'dep', name: '보증금', value: capex.deposit, color: C.calm },
                  { key: 'res', name: '남는 운영자금', value: Math.max(0, fund.reserve), color: '#d9d5cb' },
                ]}
                marker={{ value: site.budget, label: `예산 ${wonShort(site.budget)}` }}
                fmt={(v) => won(v)}
                ariaLabel="초기 투자 구성과 예산"
              />
              <Legend
                items={[
                  { name: `매몰 투자 ${wonShort(capex.sunk)}`, color: C.after, box: true },
                  { name: `보증금 ${wonShort(capex.deposit)}`, color: C.calm, box: true },
                  { name: `남는 운영자금 ${wonShort(Math.max(0, fund.reserve))}`, color: '#d9d5cb', box: true },
                ]}
              />
              <div className="rule" />
              <table className="tbl">
                <tbody>
                  {capexRows.map((r) => (
                    <tr key={r.k}>
                      <td className="txt">{r.k}</td>
                      <td className="barcell" style={{ width: '38%' }}>
                        <i className="inbar" style={{ width: `${((r.v / capexMax) * 100).toFixed(1)}%` }} />
                      </td>
                      <td>{won(r.v, { unit: false })}</td>
                    </tr>
                  ))}
                  <tr>
                    <td className="txt" style={{ fontWeight: 650 }}>
                      합계
                    </td>
                    <td />
                    <td style={{ fontWeight: 700 }}>{won(capex.total, { unit: false })}</td>
                  </tr>
                  <tr>
                    <td className="txt">대출 (5년 원리금 균등 가정)</td>
                    <td />
                    <td>{fund.loan > 0.5 ? won(fund.loan, { unit: false }) : '없음'}</td>
                  </tr>
                </tbody>
              </table>
            </>
          ) : (
            <div className="sub">불러오는 중…</div>
          )}
        </div>
      </section>

      {/* ── 업종 비교 */}
      <section className="sheet c7">
        <div className="sheet-head">
          <h3>이 자리에서 업종 4종을 열어 보면</h3>
          <span className="code">SCOUT</span>
          <span className="sp" />
          <span className="note">
            {scout.phase === 'running' ? `정찰 중 ${scout.done}/${scout.total}` : '업종마다 설계안 30개 × 위기 20종'}
          </span>
        </div>
        <div className="sheet-body">
          <table className="tbl">
            <thead>
              <tr>
                <th>업종</th>
                <th>원안 생존율</th>
                <th style={{ width: '24%', textAlign: 'left' }}>제안안 생존율</th>
                <th>36개월 누적(중앙)</th>
                <th>초기 투자(중앙)</th>
                <th>월매출(중앙)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {BIZ_ORDER.map((b) => {
                const r = scout.rows.find((x) => x.biz === b);
                return (
                  <tr key={b} className={b === site.biz ? 'on' : ''}>
                    <td className="txt" style={{ fontWeight: 650 }}>
                      {BIZ[b].name}
                      {rec === b ? <span className="tag-ai" style={{ marginLeft: 6 }}>추천</span> : null}
                    </td>
                    {r ? (
                      <>
                        <td>{pct(r.survB)}</td>
                        <td className="barcell">
                          <i className="inbar" style={{ width: `${(r.survA * 62).toFixed(1)}%` }} />
                          {pct(r.survA)}
                        </td>
                        <td>{wonShort(r.medCumA, true)}</td>
                        <td>{wonShort(r.medCapex)}</td>
                        <td>{wonShort(r.medRev)}</td>
                      </>
                    ) : (
                      <td colSpan={5} className="txt sub">
                        정찰 대기 중…
                      </td>
                    )}
                    <td>
                      {b === site.biz ? (
                        <span className="sub">지금 업종</span>
                      ) : (
                        <button type="button" className="btn small" onClick={() => act().setBiz(b)}>
                          이 업종으로
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="sub" style={{ marginTop: 8 }}>
            추천은 제안안 생존율 → 버틴 비율 → 36개월 누적 중앙값 순으로 고릅니다. 표본이 작아(업종당 600칸) 1만 번 결과와 몇 %p 차이 날 수 있습니다.
          </p>
        </div>
      </section>

      {/* ── 설계안 순위 */}
      <section className="sheet c12">
        <div className="sheet-head">
          <h3>가장 오래 버틴 설계안</h3>
          <span className="code">TOP 10 / 500</span>
          <span className="sp" />
          <span className="note">
            {sweep.phase === 'done' ? (selRank >= 0 ? `지금 보는 ${designCode(sel.f)}: ${selRank + 1}위 · AI 최적안 = 검증을 모두 통과한 첫 설계` : '') : sweep.phase === 'running' ? '1만 번을 다 돌리면 순위가 정해집니다' : '‘1만 번 열어 보기’를 누르면 순위가 나옵니다'}
          </span>
        </div>
        <div className="sheet-body tight">
          {top.length > 0 && result ? (
            <table className="tbl">
              <thead>
                <tr>
                  <th>순위</th>
                  <th>도면</th>
                  <th>유형</th>
                  <th>{unitName(site.biz)}</th>
                  <th>피크 인력</th>
                  <th style={{ width: '18%', textAlign: 'left' }}>위기 20종 생존</th>
                  <th>36개월 누적(평균)</th>
                  <th>최악 위기의 누적</th>
                  <th>초기 투자</th>
                  <th>검증 16항</th>
                </tr>
              </thead>
              <tbody>
                {top.map((r, k) => {
                  const vet = sweep.vetted.find((v) => v.f === r.f);
                  return (
                  <tr key={r.f} className={`click${r.f === sel.f ? ' on' : ''}`} onClick={() => act().select(r.f, sel.scn)}>
                    <td>{k + 1}</td>
                    <td style={{ fontWeight: 700 }}>
                      {designCode(r.f)}
                      {sweep.best === r.f ? <span className="tag-ai" style={{ marginLeft: 6 }}>AI 최적안</span> : null}
                    </td>
                    <td className="txt">{bp.archNames[Math.min(bp.archNames.length - 1, famV(result, r.f, FM.arch))]}</td>
                    <td>{int(famV(result, r.f, FM.seatsA))}</td>
                    <td>{int(famV(result, r.f, FM.staffA))}명</td>
                    <td className="barcell">
                      <i className="inbar" style={{ width: `${(r.surv / 20) * 60}%` }} />
                      {r.surv}/20
                    </td>
                    <td>{wonShort(r.cum, true)}</td>
                    <td>{wonShort(r.worst, true)}</td>
                    <td>{wonShort(famV(result, r.f, FM.capexA))}</td>
                    <td className={vet ? (vet.passed === vet.total ? 'delta-up' : 'delta-down') : undefined}>{vet ? `${vet.passed === vet.total ? '✓' : '✕'} ${vet.passed}/${vet.total}` : '…'}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="sub" style={{ padding: '10px 0' }}>
              아직 순위가 없습니다.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
