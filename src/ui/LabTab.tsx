// 탭 4 — Before / After 실험실. 원안과 제안안을 같은 피크에 나란히 열고, 제안안은 직접 고쳐 본다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ADDABLE, BIZ, FIX, REGIMES, VERIFY_RUNS, flowLost } from '../engine';
import type { FlowKind } from '../engine';
import { int, meters, num, perMin, secs } from '../lib/format';
import { useApp } from '../state/store';
import { C, Legend, LineChart } from './charts';
import type { Series } from './charts';
import { designCode, josa } from './common';
import { PlanCanvas } from './PlanCanvas';
import { LiveRun, peakReport, peakSetup, useLive } from './live';
import type { PeakReport, PeakSetup } from './live';

const SPEEDS = [1, 4, 12];
/** 지표 카드에 쓰는 반복 횟수 — 검증 16항과 같은 실행을 쓴다 */
const RUNS = VERIFY_RUNS;

function PlanStatus({ run, setup, regime }: { run: LiveRun; setup: PeakSetup; regime: number }) {
  const snap = useLive(run);
  const r = REGIMES[regime] ?? REGIMES[0]!;
  return (
    <div className="plan-status" role="status">
      {r.code} · {r.name} ({perMin(setup.lambda)}명/분) · 직원 {setup.staff} · 완료 {int(snap.done)} · 대기 {snap.queue}
      {snap.outside > 0 ? ` (문 밖 ${snap.outside})` : ''} · 이탈 {int(snap.lost)}
    </div>
  );
}

/** 흐름 판정: 화면 없이 끝까지 돌린 결과로 매긴다 */
function flowFlag(setup: PeakSetup, rep: PeakReport | null): { cls: 'ok' | 'mid' | 'bad'; text: string } {
  if (!setup.nav.ok || !rep) return { cls: 'bad', text: '동선 끊김' };
  const st = rep.stats;
  // 검증 16항과 같은 기준: 테이블형은 돌아선 손님 전체, 그 외는 줄·동선 때문에 놓친 손님
  const lostN = setup.bp.flow === 'table' ? st.lost : flowLost(st);
  const loss = st.arrivals > 0 ? lostN / st.arrivals : 0;
  const limit = setup.bp.flow === 'table' ? 0.15 : 0.08;
  const jam = st.windowSec > 0 ? Math.max(st.overflowFrac, st.holdSec / st.windowSec) : 0;
  const what = setup.bp.flow === 'table' ? '자리 부족 이탈' : '대기 이탈';
  if (jam > 0.25) return { cls: 'bad', text: '동선 정체' };
  if (loss > limit) return { cls: 'bad', text: `${what} ${(loss * 100).toFixed(0)}%` };
  if (jam > 0.1) return { cls: 'mid', text: '동선 주의' };
  if (loss > limit / 2) return { cls: 'mid', text: `${what} ${(loss * 100).toFixed(0)}%` };
  return { cls: 'ok', text: '흐름 원활' };
}

/** 놓친 손님: 줄·동선 때문에 / 자리가 없어서. 테이블형은 둘 다 자리를 못 잡은 것이라 하나로 적는다 */
function lostText(flow: FlowKind, rep: PeakReport | null): string {
  if (!rep) return '이탈 —';
  if (flow === 'table') return `자리 부족 이탈 ${num(rep.stats.lost)}명`;
  return `대기 이탈 ${num(flowLost(rep.stats))} · 만석 이탈 ${num(rep.stats.lostSeat)}명`;
}

const waitOf = (flow: FlowKind, rep: PeakReport | null): number => (rep ? (flow === 'counter' ? rep.stats.waitTotal : rep.stats.waitQ) : NaN);
const WAIT_NAME: Record<FlowKind, string> = { counter: '도착 → 수령', browse: '계산 대기', table: '착석 대기' };

/**
 * 변화 표기. 화살표는 숫자가 늘었는지 줄었는지, 낱말은 그게 좋은지 나쁜지.
 * eps보다 작은 차이는 반복 실행의 흔들림으로 보고 '비슷함'으로 적는다.
 * neutral이면 좋고 나쁨을 매기지 않는다(조건이 달라 견줄 수 없을 때).
 */
function Delta({ a, b, lowerBetter, eps, neutral }: { a: number; b: number; lowerBetter: boolean; eps: number; neutral?: boolean }) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return <span className="d">—</span>;
  const diff = b - a;
  if (Math.abs(diff) < eps) return <span className="d">비슷함</span>;
  const good = lowerBetter ? diff < 0 : diff > 0;
  const size = Math.abs(a) < 1e-9 ? Math.abs(diff).toFixed(1) : `${Math.abs((diff / a) * 100).toFixed(0)}%`;
  const arrow = diff > 0 ? '▲' : '▼';
  if (neutral) {
    return (
      <span className="d">
        {arrow} {size}
      </span>
    );
  }
  return (
    <span className={`d ${good ? 'delta-up' : 'delta-down'}`}>
      {arrow} {size} {good ? '개선' : '악화'}
    </span>
  );
}

function pairSeries(b: ArrayLike<number> | undefined, a: ArrayLike<number> | undefined, afterName: string, end: boolean): Series[] {
  return [
    { key: 'b', name: '원안', color: C.before, values: b ?? [], dash: true, end },
    { key: 'a', name: afterName, color: C.after, values: a ?? [], end },
  ];
}

const maxOf = (v: ArrayLike<number> | undefined): number => {
  let m = 0;
  if (v) for (let i = 0; i < v.length; i++) if (v[i]! > m) m = v[i]!;
  return m;
};

export function LabTab() {
  const site = useApp((s) => s.site);
  const seed = useApp((s) => s.seed);
  const detail = useApp((s) => s.detail);
  const work = useApp((s) => s.work);
  const workDirty = useApp((s) => s.workDirty);
  const fixSel = useApp((s) => s.fixSel);
  const regime = useApp((s) => s.regime);
  const speed = useApp((s) => s.speed);
  const sel = useApp((s) => s.sel);
  const verify = useApp((s) => s.verify);
  const act = useApp.getState;

  const [paused, setPaused] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const rate = useRef(speed);
  rate.current = paused ? 0 : speed;
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const say = (msg: string): void => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 2600);
  };
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  const bp = BIZ[site.biz];
  const flow = bp.flow;
  const raw = detail?.raw ?? null;
  const rawLayout = raw?.layout;
  const rawOps = raw?.ops;
  const workLayout = work?.layout;
  const workOps = work?.ops;
  const setupB = useMemo(() => (rawLayout && rawOps ? peakSetup(site, rawLayout, rawOps, regime) : null), [site, rawLayout, rawOps, regime]);
  const setupA = useMemo(() => (workLayout && workOps ? peakSetup(site, workLayout, workOps, regime) : null), [site, workLayout, workOps, regime]);

  const runB = useMemo(() => new LiveRun(), []);
  const runA = useMemo(() => new LiveRun(), []);
  useEffect(() => runB.reset(setupB, seed + 101), [runB, setupB, seed]);
  useEffect(() => runA.reset(setupA, seed + 101), [runA, setupA, seed]);

  // 지표 카드: 같은 조건을 화면 없이 여러 번 끝까지 돌린 평균
  const repB = useMemo(() => (setupB ? peakReport(setupB, seed, RUNS) : null), [setupB, seed]);
  const repA = useMemo(() => (setupA ? peakReport(setupA, seed, RUNS) : null), [setupA, seed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const st = useApp.getState();
      const digit = /^(?:Digit|Numpad)([1-6])$/.exec(e.code);
      if (digit) {
        st.setRegime(Number(digit[1]) - 1);
        return;
      }
      if (e.code === 'KeyR' && st.fixSel) {
        if (!st.rotateFixture(st.fixSel)) say('돌려 놓을 자리가 없습니다');
      } else if ((e.code === 'Delete' || e.code === 'Backspace') && st.fixSel) {
        e.preventDefault();
        st.removeFixture(st.fixSel);
      } else if (e.code === 'Escape') {
        st.selectFixture(null);
        setAdding(false);
      } else if (e.code === 'Space' && !(t && t.tagName === 'BUTTON')) {
        e.preventDefault();
        setPaused((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!detail || !work || !setupA || !setupB || !raw) {
    return (
      <div className="empty">
        <span className="spin" />
        <p className="sub">설계안을 불러오는 중…</p>
      </div>
    );
  }

  const code = designCode(sel.f);
  const afterName = workDirty ? '내 수정안' : '제안안';
  const flagB = flowFlag(setupB, repB);
  const flagA = flowFlag(setupA, repA);
  const waitB = waitOf(flow, repB);
  const waitA = waitOf(flow, repA);
  const fp = bp.flowP;
  const winMin = Math.round(fp.window / 60);
  const nB = repB?.series?.t.length ?? 0;
  const nA = repA?.series?.t.length ?? 0;
  const n = Math.max(nB, nA);
  const xTicks = n > 1 ? [0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round(((n - 1) * 3) / 4), n - 1] : [0];
  const tLabel = (i: number): string => `${((i * 5) / 60).toFixed(i * 5 >= 600 ? 0 : 1)}분`;
  const warmIdx = Math.round(fp.warmup / 5);
  const warmMark = fp.warmup > 0 ? [{ x: warmIdx, label: '집계 시작' }] : [];
  // 줄이 거의 없는 설계에서 0.1명짜리 흔들림이 그림을 가득 채우지 않게, 세로축은 적어도 1명까지 잡는다
  const qMax = Math.max(maxOf(repB?.series?.queue), maxOf(repA?.series?.queue));
  // 가격·인테리어가 다르면 찾아오는 손님 수부터 다르다 — 처리 인원을 좋고 나쁨으로 견주지 않는다
  const demandDiffers = Math.abs(setupA.lambda - setupB.lambda) > setupB.lambda * 0.02;
  const selFix = fixSel ? work.layout.fixtures.find((f) => f.id === fixSel) : undefined;
  const navB = setupB.nav;
  const navA = setupA.nav;
  const segRows: Array<{ k: string; b: number; a: number }> =
    flow === 'counter'
      ? [
          { k: '입구 → 주문', b: navB.m.walkOrder, a: navA.m.walkOrder },
          { k: '주문 → 픽업', b: navB.m.walkPickup, a: navA.m.walkPickup },
          { k: '픽업 → 출구', b: navB.m.walkExit, a: navA.m.walkExit },
        ]
      : flow === 'browse'
        ? [
            { k: '입구 → 계산대', b: navB.m.walkOrder, a: navA.m.walkOrder },
            { k: '계산대 → 출구', b: navB.m.walkExit, a: navA.m.walkExit },
          ]
        : [{ k: '입구 → 출구', b: navB.m.walkExit, a: navA.m.walkExit }];
  const segMax = Math.max(1, ...segRows.flatMap((r) => [r.b, r.a]));

  return (
    <div className="lab">
      <div className="lab-bar">
        <button type="button" className="btn small" disabled={!selFix} onClick={() => selFix && !act().rotateFixture(selFix.id) && say('돌려 놓을 자리가 없습니다')} title="고른 집기를 90° 돌린다 (R)">
          <span className="kbd">R</span> 90° 회전
        </button>
        <div style={{ position: 'relative' }}>
          <button type="button" className={`btn small${adding ? ' on' : ''}`} onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
            + 집기 추가
          </button>
          {adding ? (
            <div className="pop" style={{ left: 0, top: 'calc(100% + 4px)', width: 200 }}>
              {ADDABLE[site.biz].map((k) => (
                <button
                  type="button"
                  className="pop-item"
                  key={k}
                  onClick={() => {
                    if (!act().addFixture(k)) say(`${josa(FIX[k].name, '을', '를')} 놓을 빈자리가 없습니다`);
                    setAdding(false);
                  }}
                >
                  <span className="t">{FIX[k].name}</span>
                  <span className="r">
                    {FIX[k].w}×{FIX[k].d}m{FIX[k].seats > 0 ? ` · ${FIX[k].seats}석` : ''}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <button type="button" className="btn small" disabled={!selFix} onClick={() => selFix && act().removeFixture(selFix.id)} title="고른 집기를 뺀다 (Del)">
          삭제
        </button>
        <button type="button" className="btn small" onClick={() => act().clearSeating()}>
          {flow === 'browse' ? '진열 비우기' : '좌석 비우기'}
        </button>
        <button type="button" className="btn small" disabled={!workDirty} onClick={() => act().resetWork()}>
          되돌리기
        </button>
        <span style={{ width: 8 }} />
        <div className="seg small" role="group" aria-label="피크 상황">
          {REGIMES.map((r, i) => (
            <button type="button" key={r.code} className={regime === i ? 'on' : ''} onClick={() => act().setRegime(i)} title={`${r.code} · ${r.note}`}>
              <span className="kbd">{r.key}</span>
              {r.name}
            </button>
          ))}
        </div>
        <div className="seg small" role="group" aria-label="재생 속도">
          {SPEEDS.map((s) => (
            <button
              type="button"
              key={s}
              className={!paused && speed === s ? 'on' : ''}
              onClick={() => {
                act().setSpeed(s);
                setPaused(false);
              }}
            >
              ×{s}
            </button>
          ))}
          <button type="button" className={paused ? 'on' : ''} onClick={() => setPaused((v) => !v)} aria-pressed={paused}>
            {paused ? '재생' : '정지'}
          </button>
        </div>
        <span style={{ flex: 1 }} />
        {notice ? <span className="flow-flag mid">{notice}</span> : verify ? <span className="sub">검증 {verify.passed}/{verify.total} 통과</span> : null}
      </div>

      <div className="lab-plans">
        <section className="sheet plan-card">
          <div className="sheet-head">
            <h3>원안 평면</h3>
            <span className="code">BEFORE · {code}</span>
            <span className="sp" />
            <span className={`flow-flag ${flagB.cls}`}>{flagB.text}</span>
          </div>
          <PlanCanvas layout={raw.layout} setup={setupB} run={runB} rate={rate} tone="before" ariaLabel="원안 평면도와 실시간 손님 흐름" />
          <PlanStatus run={runB} setup={setupB} regime={regime} />
        </section>

        <section className="sheet plan-card">
          <div className="sheet-head">
            <h3>{afterName} 평면</h3>
            <span className="code">
              AFTER · {code} · {work.name}
            </span>
            <span className="sp" />
            <span className={`flow-flag ${flagA.cls}`}>{flagA.text}</span>
          </div>
          <PlanCanvas
            layout={work.layout}
            setup={setupA}
            run={runA}
            rate={rate}
            tone="after"
            editable
            selected={fixSel}
            onSelect={(id) => act().selectFixture(id)}
            onMove={(id, x, z) => act().moveFixture(id, x, z)}
            ariaLabel="제안안 평면도와 실시간 손님 흐름. 집기를 끌어 옮길 수 있습니다"
          />
          <PlanStatus run={runA} setup={setupA} regime={regime} />
        </section>

        <section className="sheet" style={{ display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', minHeight: 0 }}>
          <div className="sheet-head">
            <h3>집기</h3>
            <span className="code">{work.layout.fixtures.length}개</span>
          </div>
          <div className="fixlist">
            {work.layout.fixtures.map((f) => (
              <button type="button" key={f.id} className={fixSel === f.id ? 'on' : ''} onClick={() => act().selectFixture(fixSel === f.id ? null : f.id)}>
                <span>{FIX[f.kind].name}</span>
                <span className="pos">
                  {f.x.toFixed(1)}, {f.z.toFixed(1)} · {f.rot}°
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>

      <div className="metrics">
        <section className="sheet">
          <div className="sheet-head">
            <h3>평균 대기 · 줄 길이</h3>
            <span className="sp" />
            <span className="note">{WAIT_NAME[flow]}</span>
          </div>
          <div className="sheet-body tight">
            <div className="metric-vals">
              <div>
                <div className="who">원안</div>
                <div className="v b">{secs(waitB)}</div>
              </div>
              <div>
                <div className="who">{afterName}</div>
                <div className="v">{secs(waitA)}</div>
              </div>
              <Delta a={waitB} b={waitA} lowerBetter eps={Math.max(3, waitB * 0.03)} />
            </div>
            <LineChart
              series={pairSeries(repB?.series?.queue, repA?.series?.queue, afterName, false)}
              height={118}
              yFmt={(v) => `${num(v, 1)}${flow === 'table' ? '팀' : '명'}`}
              xFmt={tLabel}
              xTicks={xTicks}
              zero
              yMax={qMax < 1 ? 1 : undefined}
              marks={warmMark}
              ariaLabel="시간에 따른 줄 길이: 원안과 제안안"
            />
            <Legend items={[{ name: '원안', color: C.before, dash: true }, { name: afterName, color: C.after }]} />
          </div>
        </section>

        <section className="sheet">
          <div className="sheet-head">
            <h3>{winMin}분 처리 · 처리율</h3>
            <span className="sp" />
            <span className="note">집계 구간 {winMin}분 · {RUNS}회 평균</span>
          </div>
          <div className="sheet-body tight">
            <div className="metric-vals">
              <div>
                <div className="who">원안</div>
                <div className="v b">
                  {repB ? num(repB.stats.served) : '—'}명
                </div>
                <div className="who">
                  {repB ? num(repB.stats.servedRate, 2) : '—'}명/분 · {lostText(flow, repB)}
                </div>
              </div>
              <div>
                <div className="who">{afterName}</div>
                <div className="v">{repA ? num(repA.stats.served) : '—'}명</div>
                <div className="who">
                  {repA ? num(repA.stats.servedRate, 2) : '—'}명/분 · {lostText(flow, repA)}
                </div>
              </div>
              <Delta a={repB?.stats.served ?? NaN} b={repA?.stats.served ?? NaN} lowerBetter={false} eps={0.5} neutral={demandDiffers} />
            </div>
            {demandDiffers ? (
              <p className="metric-note">
                찾아오는 손님부터 다릅니다: 분당 {perMin(setupB.lambda)} → {perMin(setupA.lambda)}명 (가격·인테리어 차이). 처리 인원은 좋고 나쁨으로 견주지 않습니다.
              </p>
            ) : null}
            <LineChart series={pairSeries(repB?.series?.served, repA?.series?.served, afterName, true)} height={104} yFmt={(v) => `${num(v, Number.isInteger(v) ? 0 : 1)}명`} xFmt={tLabel} xTicks={xTicks} zero yWhole marks={warmMark} ariaLabel="시간에 따른 누적 처리 인원: 원안과 제안안" />
          </div>
        </section>

        <section className="sheet">
          <div className="sheet-head">
            <h3>걷는 거리 · 구간</h3>
            <span className="sp" />
            <span className="note">손님 한 명의 주 동선</span>
          </div>
          <div className="sheet-body tight">
            <div className="metric-vals">
              <div>
                <div className="who">원안</div>
                <div className="v b">{meters(navB.m.walkTotal)}</div>
              </div>
              <div>
                <div className="who">{afterName}</div>
                <div className="v">{meters(navA.m.walkTotal)}</div>
              </div>
              <Delta a={navB.m.walkTotal} b={navA.m.walkTotal} lowerBetter eps={0.2} />
            </div>
            <table className="tbl">
              <thead>
                <tr>
                  <th>구간</th>
                  <th style={{ width: '30%' }}>원안</th>
                  <th style={{ width: '30%' }}>{afterName}</th>
                </tr>
              </thead>
              <tbody>
                {segRows.map((r) => (
                  <tr key={r.k}>
                    <td className="txt">{r.k}</td>
                    <td className="barcell">
                      <i className="inbar" style={{ width: `${(r.b / segMax) * 50}%`, background: 'var(--graphite)' }} />
                      {meters(r.b)}
                    </td>
                    <td className="barcell">
                      <i className="inbar" style={{ width: `${(r.a / segMax) * 50}%` }} />
                      {meters(r.a)}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td className="txt">가장 좁은 통로</td>
                  <td>{meters(navB.m.aisleMin)}</td>
                  <td>{meters(navA.m.aisleMin)}</td>
                </tr>
                <tr>
                  <td className="txt">줄 ↔ 나가는 길 겹침</td>
                  <td>{meters(navB.conflicts.exitSlots.length * 0.6)}</td>
                  <td>{meters(navA.conflicts.exitSlots.length * 0.6)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
