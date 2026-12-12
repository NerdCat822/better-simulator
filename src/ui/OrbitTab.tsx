// 탭 1 — 3D 궤도 · 1만 스웜. 가게를 360° 돌려 보면서 피크 손님 흐름을 실시간으로 본다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ADDABLE, BIZ, CF, CU, FIX, PREOP_NAME, REGIMES, SCENARIOS, TIER_NAMES, cellF, cellU, scenarioName, unitsOf } from '../engine';
import type { Design, Tier } from '../engine';
import { clock, int, pad, perMin, wonShort } from '../lib/format';
import { VET_N, runNo, useApp } from '../state/store';
import { StoreScene } from '../three/StoreScene';
import type { ViewPreset } from '../three/StoreScene';
import { STATUS_NAME, StatusTag, designCode, hoursText, josa, tally, unitName, useTip } from './common';
import { LiveRun, peakSetup, useLive } from './live';
import type { PeakSetup } from './live';

const VIEWS: Array<{ id: ViewPreset; name: string }> = [
  { id: 'orbit', name: '궤도' },
  { id: 'iso', name: 'ISO' },
  { id: 'top', name: '2D' },
];

const SPEEDS = [1, 4, 12];

// ───────────────────────── 실시간 계기 ─────────────────────────

function StatusBar({ run, setup, regime, paused, hint }: { run: LiveRun; setup: PeakSetup | null; regime: number; paused: boolean; hint: string }) {
  const snap = useLive(run);
  const r = REGIMES[regime] ?? REGIMES[0]!;
  return (
    <div className="statusbar" role="status">
      <span>
        <i className={`live${paused || !snap.ok ? ' off' : ''}`} />
        {r.code} · {r.name} ({setup ? perMin(setup.lambda) : '—'}명/분)
      </span>
      <span>직원 {setup ? setup.staff : '—'}</span>
      <span>완료 {int(snap.done)}</span>
      <span className={snap.outside > 0 ? 'hot' : undefined}>대기 {snap.queue}</span>
      <span className={snap.lost > 0 ? 'hot' : undefined}>이탈 {int(snap.lost)}</span>
      <span className="dim">{paused ? '일시정지' : clock(snap.t)}</span>
      <span className="fill dim">{hint}</span>
    </div>
  );
}

const LED_N = 16;

function LiveGauges({ run, setup }: { run: LiveRun; setup: PeakSetup | null }) {
  const snap = useLive(run);
  const hot = useMemo(() => {
    const c = setup?.nav.conflicts;
    return new Set<number>(c ? [...c.exitSlots, ...c.pickSlots, ...c.queueInZone] : []);
  }, [setup]);
  if (!setup) return <div className="sub">설계안을 불러오는 중…</div>;
  const flow = setup.bp.flow;
  const cap = snap.queueCap;
  const inLeds = Math.min(LED_N, cap);
  const ratio = (a: number, b: number): string => `${Math.round(Math.min(1, b > 0 ? a / b : 0) * 100)}%`;
  return (
    <div style={{ display: 'grid', gap: 7 }}>
      <div>
        <div className="gauge-row" style={{ gridTemplateColumns: '1fr auto' }}>
          <span className="k">{flow === 'table' ? '입구 대기' : '주문 줄'} · 16칸 LED</span>
          <span className="v">
            {snap.queue} / 실내 {cap}
            {snap.outside > 0 ? ` · 문 밖 ${snap.outside}` : ''}
          </span>
        </div>
        <div className="leds" aria-hidden="true">
          {Array.from({ length: LED_N }, (_, i) => {
            const out = i >= inLeds;
            const on = i < snap.queue;
            return <i key={i} className={`led${out ? ' out' : ''}${on ? (out ? ' on' : hot.has(i) ? ' hot' : ' on') : ''}`} />;
          })}
        </div>
        <div className="strip-legend" style={{ marginTop: 5 }}>
          <span>
            <i className="sw" style={{ background: 'var(--blue)' }} />
            실내 줄
          </span>
          <span>
            <i className="sw" style={{ background: 'var(--serious)' }} />
            동선과 겹친 자리
          </span>
          <span>
            <i className="sw" style={{ background: 'var(--crit)' }} />문 밖
          </span>
        </div>
      </div>
      {flow === 'counter' && (
        <div className="gauge-row">
          <span className="k">픽업 대기</span>
          <div className={`bar${snap.overflow > 0 ? ' hot' : ''}`}>
            <i style={{ width: ratio(snap.pickup, snap.pickupCap) }} />
          </div>
          <span className="v">
            {snap.pickup} / {snap.pickupCap}명{snap.overflow > 0 ? ` · 넘침 ${snap.overflow}` : ''}
          </span>
        </div>
      )}
      {snap.seats > 0 && (
        <div className="gauge-row">
          <span className="k">좌석</span>
          <div className="bar">
            <i style={{ width: ratio(snap.seated, snap.seats) }} />
          </div>
          <span className="v">
            {snap.seated} / {snap.seats}석
          </span>
        </div>
      )}
      <div className="gauge-row">
        <span className="k">직원</span>
        <div className="bar">
          <i style={{ width: ratio(snap.busy, snap.staff) }} />
        </div>
        <span className="v">
          {snap.busy} / {snap.staff}명 가동
        </span>
      </div>
      <div className="gauge-row">
        <span className="k">매장 안</span>
        <div className={`bar${snap.holding > 0 ? ' hot' : ''}`}>
          <i style={{ width: ratio(snap.inside, Math.max(1, setup.nav.m.standCap)) }} />
        </div>
        <span className="v">
          {snap.inside}명{snap.holding > 0 ? ` · 막혀 선 ${snap.holding}` : ''}
        </span>
      </div>
    </div>
  );
}

// ───────────────────────── 탭 ─────────────────────────

export function OrbitTab() {
  const site = useApp((s) => s.site);
  const seed = useApp((s) => s.seed);
  const detail = useApp((s) => s.detail);
  const work = useApp((s) => s.work);
  const workDirty = useApp((s) => s.workDirty);
  const view = useApp((s) => s.view);
  const regime = useApp((s) => s.regime);
  const speed = useApp((s) => s.speed);
  const fixSel = useApp((s) => s.fixSel);
  const sel = useApp((s) => s.sel);
  const sweep = useApp((s) => s.sweep);
  const fan = useApp((s) => s.fan);
  const evalRes = useApp((s) => s.evalRes);
  const verify = useApp((s) => s.verify);
  const checking = useApp((s) => s.checking);
  const act = useApp.getState;

  const [preset, setPreset] = useState<ViewPreset>('orbit');
  const [revolve, setRevolve] = useState(false);
  const [heat, setHeat] = useState(true);
  const [swarm, setSwarm] = useState(false);
  const [paused, setPaused] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [glError, setGlError] = useState<string | null>(null);
  const [scene, setScene] = useState<StoreScene | null>(null);
  const [nudge, setNudge] = useState(0);
  const { tip, show, hide } = useTip();

  const glRef = useRef<HTMLDivElement>(null);
  const lblRef = useRef<HTMLDivElement>(null);
  const run = useMemo(() => new LiveRun(), []);
  const rate = useRef(speed);
  rate.current = paused ? 0 : speed;
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 2600);
  }, []);
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  const bp = BIZ[site.biz];
  const design: Design | null = view === 'B' ? (detail?.raw ?? null) : work;
  const layout = design?.layout;
  const ops = design?.ops;
  const setup = useMemo(() => (layout && ops ? peakSetup(site, layout, ops, regime) : null), [site, layout, ops, regime]);

  // 장면은 한 번만 만든다
  useEffect(() => {
    const host = glRef.current;
    const labels = lblRef.current;
    if (!host || !labels) return;
    let sc: StoreScene;
    try {
      sc = new StoreScene(host, labels, {
        onSelect: (id) => useApp.getState().selectFixture(id),
        onMove: (id, x, z) => {
          if (!useApp.getState().moveFixture(id, x, z)) setNudge((v) => v + 1);
        },
        onSwarmHover: (cell, x, y) => {
          const st = useApp.getState();
          const r = st.sweep.result;
          if (!cell || !r || !r.done[cell.f]) {
            hide();
            return;
          }
          const i = cell.scn * r.F + cell.f;
          const s = SCENARIOS[cell.scn]!;
          const b = cellU(r, i, CU.statusB);
          const a = cellU(r, i, CU.statusA);
          show(
            { clientX: x, clientY: y },
            <>
              <div className="th">
                STORE RUN #{pad(runNo(cell.f, cell.scn), 5)} · {designCode(cell.f)}
              </div>
              <div className="tr">
                <span>
                  {s.code} {scenarioName(s, BIZ[st.site.biz])}
                </span>
              </div>
              <div className="tr">
                <span>원안 → 제안안</span>
                <span>
                  {STATUS_NAME[b] ?? '—'} → {STATUS_NAME[a] ?? '—'}
                </span>
              </div>
              <div className="tr">
                <span>36개월 누적(제안안)</span>
                <span>{wonShort(cellF(r, i, CF.cumA), true)}</span>
              </div>
            </>,
          );
        },
        onSwarmPick: (cell) => useApp.getState().select(cell.f, cell.scn),
      });
    } catch (e) {
      setGlError(e instanceof Error ? e.message : String(e));
      return;
    }
    sc.setTick((dt) => run.step(dt, rate.current));
    setScene(sc);
    return () => {
      sc.dispose();
      setScene(null);
    };
  }, [run, show, hide]);

  // 배치·상황이 바뀌면 가게를 다시 짓고 피크를 처음부터 재생한다
  useEffect(() => {
    if (!scene || !setup || !layout) return;
    scene.setStore(layout, setup.nav, { editable: view === 'P', staff: setup.staff, keepCamera: true });
    run.reset(setup, seed + 101);
    scene.setSim(run.sim);
  }, [scene, setup, layout, view, seed, run, nudge]);

  useEffect(() => {
    scene?.setSelected(view === 'P' ? fixSel : null);
  }, [scene, fixSel, view, layout]);
  useEffect(() => {
    scene?.setView(preset);
  }, [scene, preset]);
  useEffect(() => {
    scene?.setRevolve(revolve);
  }, [scene, revolve]);
  useEffect(() => {
    scene?.setHeat(heat);
  }, [scene, heat]);

  // 1만 스웜
  const result = sweep.result;
  const hasCells = !!result && result.nDone > 0;
  useEffect(() => {
    if (!scene) return;
    const st = useApp.getState();
    if (swarm && st.sweep.result) scene.setSwarm({ result: st.sweep.result, sel: st.sel });
    else scene.setSwarm(null);
    if (!swarm) hide();
  }, [scene, swarm, result, hide]);
  useEffect(() => {
    if (scene && swarm && result) scene.refreshSwarm({ result, sel });
  }, [scene, swarm, result, sweep.rev, sel]);
  useEffect(() => {
    if (swarm && !hasCells) setSwarm(false);
  }, [swarm, hasCells]);

  // 단축키: 1–6 상황, P/B 비교, R 회전, Del 삭제, Space 일시정지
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
      switch (e.code) {
        case 'KeyP':
          st.setView('P');
          break;
        case 'KeyB':
          st.setView('B');
          break;
        case 'KeyR':
          if (st.fixSel && st.view === 'P') {
            if (!st.rotateFixture(st.fixSel)) say('돌려 놓을 자리가 없습니다');
          } else setRevolve((v) => !v);
          break;
        case 'Delete':
        case 'Backspace':
          if (st.fixSel && st.view === 'P') {
            e.preventDefault();
            st.removeFixture(st.fixSel);
          }
          break;
        case 'Escape':
          st.selectFixture(null);
          setSwarm(false);
          break;
        case 'Space':
          if (t && t.tagName === 'BUTTON') return;
          e.preventDefault();
          setPaused((v) => !v);
          break;
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [say]);

  const exportGlb = async (): Promise<void> => {
    if (!scene) return;
    try {
      const blob = await scene.exportGLB();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `better-simulator-${site.district.id}-${designCode(sel.f)}.glb`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      say('GLB 파일로 내보냈습니다 (바닥·벽·집기)');
    } catch {
      say('내보내기에 실패했습니다');
    }
  };

  // ── 사이드 패널에 쓰는 값
  const rank = sweep.ranks.findIndex((r) => r.f === sel.f);
  const scn = SCENARIOS[sel.scn]!;
  const cellNow = evalRes?.cells[sel.scn];
  const statusNow = workDirty ? (cellNow ? cellNow.statusA : null) : detail ? detail.after.status : null;
  const monthNow = workDirty ? (cellNow?.monthA ?? 0) : (detail?.after.collapseMonth ?? 0);
  const units = design ? unitsOf(design.layout, bp) : 0;
  const rawUnits = detail ? unitsOf(detail.raw.layout, bp) : 0;
  const propUnits = detail ? unitsOf(detail.prop.layout, bp) : 0;
  const selFix = fixSel && work ? work.layout.fixtures.find((f) => f.id === fixSel) : undefined;
  const groups = useMemo(() => {
    const out: Array<{ name: string; pass: number; items: NonNullable<typeof verify>['checks'] }> = [];
    for (const c of verify?.checks ?? []) {
      let g = out.find((x) => x.name === c.group);
      if (!g) {
        g = { name: c.group, pass: 0, items: [] };
        out.push(g);
      }
      g.items.push(c);
      if (c.pass) g.pass += 1;
    }
    return out;
  }, [verify]);

  const pickScn = (s: number): void => act().select(sel.f, s);

  return (
    <div className="orbit">
      <div className="viewport">
        <div className="gl" ref={glRef} />
        <div className={`gl-labels${swarm ? ' dark' : ''}`} ref={lblRef} />

        {glError ? (
          <div className="empty">
            <h2>이 브라우저에서는 3D(WebGL)를 켤 수 없습니다</h2>
            <p className="sub">‘Before / After 실험실’ 탭의 2D 도면으로 같은 흐름을 볼 수 있습니다.</p>
          </div>
        ) : null}
        {!glError && !design ? (
          <div className="empty">
            <span className="spin" />
            <p className="sub">설계안을 불러오는 중…</p>
          </div>
        ) : null}

        <div className="hud tl">
          {swarm ? (
            <div className="titleblock">
              <div>
                <span className="k">10K SWARM</span>
                <span className="v">가게 1만 곳</span>
              </div>
              <div>
                <span className="k">막대 높이</span>
                <span className="v">36개월 누적 손익(제안안)</span>
              </div>
              <div>
                <span className="k">배열</span>
                <span className="v">가로 설계안 100 × 세로 유형 5 · 위기 20</span>
              </div>
            </div>
          ) : (
            <div className="titleblock">
              <div>
                <span className="k">DWG NO.</span>
                <span className="v mono">{designCode(sel.f)}</span>
              </div>
              <div>
                <span className="k">유형</span>
                <span className="v">{design?.name ?? '—'}</span>
              </div>
              <div>
                <span className="k">보기</span>
                <span className="v">{view === 'P' ? (workDirty ? '내 수정안' : '제안안 After') : '원안 Before'}</span>
              </div>
              <div>
                <span className="k">STORE RUN</span>
                <span className="v mono">#{pad(runNo(sel.f, sel.scn), 5)}</span>
              </div>
            </div>
          )}
        </div>

        <div className="hud tr">
          <div className="seg small" role="group" aria-label="카메라">
            {VIEWS.map((v) => (
              <button type="button" key={v.id} className={preset === v.id ? 'on' : ''} onClick={() => setPreset(v.id)}>
                {v.name}
              </button>
            ))}
          </div>
          <button type="button" className={`btn small${revolve ? ' on' : ''}`} onClick={() => setRevolve((v) => !v)} aria-pressed={revolve} title="천천히 한 바퀴씩 돌린다">
            자동 회전
          </button>
          {!swarm && (
            <button type="button" className={`btn small${heat ? ' on' : ''}`} onClick={() => setHeat((v) => !v)} aria-pressed={heat} title="사람이 오래 머문 바닥을 주황으로 칠한다">
              체류 히트
            </button>
          )}
          <button
            type="button"
            className={`btn small${swarm ? ' on' : ''}`}
            onClick={() => setSwarm((v) => !v)}
            aria-pressed={swarm}
            disabled={!hasCells}
            title={hasCells ? '1만 가게를 한 판에 세운다' : '1만 번 돌린 결과가 있어야 볼 수 있습니다'}
          >
            1만 스웜
          </button>
          {!swarm && (
            <button type="button" className="btn small" onClick={() => void exportGlb()} disabled={!design} title="바닥·벽·집기를 GLB(3D 모델)로 저장">
              3D 내보내기
            </button>
          )}
        </div>

        {!swarm && setup && !setup.nav.ok ? (
          <div className="banner" role="alert">
            <b>동선이 끊겼습니다</b>
            <span>{setup.nav.issues[0]?.msg ?? '손님이 지나갈 길이 없습니다'}</span>
            {view === 'P' && workDirty ? (
              <button type="button" className="btn small" onClick={() => act().resetWork()}>
                되돌리기
              </button>
            ) : null}
          </div>
        ) : null}
        {notice ? (
          <div className="banner" role="status" style={{ top: 96 }}>
            {notice}
          </div>
        ) : null}

        {swarm ? (
          <>
            <div className="hud bl">
              <div className="swarm-legend">
                <span>
                  <i className="sw" style={{ background: 'var(--w-surv)' }} />● 생존
                </span>
                <span>
                  <i className="sw" style={{ background: 'var(--w-marg)' }} />▲ 위태
                </span>
                <span>
                  <i className="sw" style={{ background: 'var(--w-coll)' }} />✕ 폐업
                </span>
                <span className="num">
                  {int((result?.nDone ?? 0) * 20)} / 10,000
                </span>
              </div>
            </div>
            <div className="hud br">
              <button type="button" className="btn small primary" onClick={() => setSwarm(false)}>
                #{pad(runNo(sel.f, sel.scn), 5)} 가게 열기
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="hud bl">
              <div className="seg small" role="group" aria-label="피크 상황">
                {REGIMES.map((r, i) => (
                  <button type="button" key={r.code} className={regime === i ? 'on' : ''} onClick={() => act().setRegime(i)} title={`${r.code} · ${r.note}`}>
                    <span className="kbd">{r.key}</span>
                    {r.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="hud br">
              <div className="seg small" role="group" aria-label="비교">
                <button type="button" className={view === 'P' ? 'on' : ''} onClick={() => act().setView('P')} title="제안안(After)">
                  <span className="kbd">P</span>
                  제안안
                </button>
                <button type="button" className={view === 'B' ? 'on' : ''} onClick={() => act().setView('B')} title="원안(Before)">
                  <span className="kbd">B</span>
                  원안
                </button>
              </div>
              <div className="seg small" role="group" aria-label="재생 속도">
                {SPEEDS.map((s) => (
                  <button type="button" key={s} className={!paused && speed === s ? 'on' : ''} onClick={() => { act().setSpeed(s); setPaused(false); }}>
                    ×{s}
                  </button>
                ))}
                <button type="button" className={paused ? 'on' : ''} onClick={() => setPaused((v) => !v)} aria-pressed={paused} title="Space">
                  {paused ? '재생' : '정지'}
                </button>
              </div>
            </div>
          </>
        )}

        <StatusBar
          run={run}
          setup={setup}
          regime={regime}
          paused={paused}
          hint={
            swarm
              ? '막대 하나 = 가게 한 곳 · 눌러서 고르기 · 드래그로 돌려 보기 · Esc 닫기'
              : view === 'P'
                ? '집기 드래그 = 옮기기 · R 회전 · Del 삭제 · 1–6 상황 · P/B 비교'
                : '1–6 상황 · P/B 비교 · 원안은 비교용(편집 불가)'
          }
        />
        {tip}
      </div>

      <aside className="side" aria-label="설계안 정보">
        <section>
          <div className="sheet-head">
            <h3>설계안</h3>
            <span className="code">DESIGN</span>
            <span className="sp" />
            {sweep.best === sel.f ? <span className="tag-ai">AI 최적안</span> : null}
            {rank >= 0 ? (
              <span className="note num">
                500개 중 {rank + 1}위
              </span>
            ) : null}
          </div>
          <div className="sheet-body">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <span className="design-code">{designCode(sel.f)}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 650 }}>
                  {design?.name ?? '—'}
                  {view === 'B' ? ' · 원안' : workDirty ? ' · 내 수정안' : ' · 제안안'}
                </div>
                <div className="sub">
                  {bp.name} · {site.areaPy}평 · {unitName(site.biz)} {units}
                  {bp.flow === 'browse' ? '대' : '석'}
                </div>
              </div>
            </div>
            {ops ? (
              <div className="chips">
                <span className="chip">
                  피크 인력 <b>{ops.staff}명</b>
                </span>
                <span className="chip">
                  가격 <b>{TIER_NAMES.price[ops.price]}</b>
                </span>
                <span className="chip">
                  재료 <b>{TIER_NAMES.ingredient[ops.ingredient]}</b>
                </span>
                <span className="chip">
                  인테리어 <b>{TIER_NAMES.interior[ops.interior]}</b>
                </span>
                <span className="chip">
                  영업 <b>{hoursText(bp, ops.hours)}</b>
                </span>
                {bp.deliveryBase > 0 ? (
                  <span className="chip">
                    배달 <b>{ops.delivery ? '병행' : '안 함'}</b>
                  </span>
                ) : null}
              </div>
            ) : null}
            <div className="rule" />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="sub">
                {scn.code} {scenarioName(scn, bp)}에서
              </span>
              {view === 'B' ? detail ? <StatusTag s={detail.before.status} month={detail.before.collapseMonth} /> : null : statusNow !== null ? <StatusTag s={statusNow} month={monthNow} /> : <span className="sub">계산 중…</span>}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
              <button
                type="button"
                className="btn small accent"
                onClick={() => {
                  act().pickBest();
                  act().setView('P');
                  setSwarm(false);
                }}
                disabled={sweep.ranks.length === 0}
                title={sweep.ranks.length === 0 ? '1만 번 돌린 뒤에 쓸 수 있습니다' : `생존 순위 상위 ${VET_N}개 가운데 검증 16항을 모두 통과한 첫 설계안`}
              >
                AI 최적안 불러오기
              </button>
              <button type="button" className="btn small" onClick={() => act().setTab(1)}>
                웨이퍼에서 고르기
              </button>
            </div>
          </div>
        </section>

        <section>
          <div className="sheet-head">
            <h3>개업 전에 설계자가 손본 것</h3>
            <span className="sp" />
            <span className="note">원안 → 제안안</span>
          </div>
          <div className="sheet-body">
            {detail ? (
              <>
                <ul className="changes">
                  {tally(detail.preOps).map((p) => (
                    <li key={p.id}>
                      {PREOP_NAME[p.id]}
                      {p.n > 1 ? ` ×${p.n}` : ''}
                    </li>
                  ))}
                  {detail.preOps.length === 0 ? <li>원안 그대로 통과 — 손댈 곳이 없었습니다</li> : null}
                </ul>
                <div className="rule" />
                <dl className="kv">
                  <dt>{unitName(site.biz)}</dt>
                  <dd>
                    {rawUnits} → {propUnits}
                  </dd>
                  <dt>피크 인력</dt>
                  <dd>
                    {detail.raw.ops.staff} → {detail.prop.ops.staff}명
                  </dd>
                  <dt>처리 한계</dt>
                  <dd>
                    {perMin(detail.m.capB)} → {perMin(detail.m.capA)}명/분
                  </dd>
                  <dt>초기 투자</dt>
                  <dd>
                    {wonShort(detail.before.funding.capex.total)} → {wonShort(detail.after.funding.capex.total)}
                  </dd>
                </dl>
              </>
            ) : (
              <div className="sub">불러오는 중…</div>
            )}
          </div>
        </section>

        <section>
          <div className="sheet-head">
            <h3>지금 매장</h3>
            <span className="code">LIVE</span>
            <span className="sp" />
            <span className="note">
              {setup ? `${String(setup.hour).padStart(2, '0')}시대 ${setup.weekend ? '주말' : '평일'} 피크` : ''}
            </span>
          </div>
          <div className="sheet-body">
            <LiveGauges run={run} setup={setup} />
          </div>
        </section>

        <section>
          <div className="sheet-head">
            <h3>위기 20종</h3>
            <span className="sp" />
            <span className="note num">{evalRes ? `${evalRes.survA}/20 생존` : checking ? '계산 중…' : ''}</span>
          </div>
          <div className="sheet-body">
            <div className="sub" style={{ marginBottom: 3 }}>
              원안
            </div>
            <div className="strip20 before">
              {SCENARIOS.map((s, i) => {
                const st = fan ? fan.statusB[i] : undefined;
                return (
                  <button
                    type="button"
                    key={s.code}
                    className={`${st === undefined ? '' : `s${st}`}${sel.scn === i ? ' cur' : ''}`}
                    onClick={() => pickScn(i)}
                    title={`${s.code} ${scenarioName(s, bp)} · 원안 ${st === undefined ? '…' : STATUS_NAME[st]}`}
                    aria-label={`${s.code} ${scenarioName(s, bp)} 원안 ${st === undefined ? '계산 중' : STATUS_NAME[st]}`}
                  />
                );
              })}
            </div>
            <div className="sub" style={{ margin: '7px 0 3px' }}>
              {workDirty ? '내 수정안' : '제안안'} (설계자 대응 포함)
            </div>
            <div className="strip20" style={checking ? { opacity: 0.45 } : undefined}>
              {SCENARIOS.map((s, i) => {
                const st = evalRes ? evalRes.cells[i]?.statusA : fan && !workDirty ? fan.statusA[i] : undefined;
                return (
                  <button
                    type="button"
                    key={s.code}
                    className={`${st === undefined ? '' : `s${st}`}${sel.scn === i ? ' cur' : ''}`}
                    onClick={() => pickScn(i)}
                    title={`${s.code} ${scenarioName(s, bp)} · ${st === undefined ? '…' : STATUS_NAME[st]}`}
                    aria-label={`${s.code} ${scenarioName(s, bp)} ${st === undefined ? '계산 중' : STATUS_NAME[st]}`}
                  />
                );
              })}
            </div>
            <div className="strip-legend">
              <span>
                <i className="sw" style={{ background: 'var(--blue)' }} />● 생존
              </span>
              <span>
                <i className="sw" style={{ background: '#9dc8f7' }} />▲ 위태
              </span>
              <span>
                <i className="sw" style={{ border: '1px solid var(--crit)' }} />✕ 폐업
              </span>
              <span>칸을 누르면 그 위기로</span>
            </div>
            {evalRes ? (
              <p className="sub" style={{ marginTop: 6 }}>
                대응 없이 버티는 위기 {evalRes.survB}개 → 설계자가 대응하면 {evalRes.survA}개.
              </p>
            ) : null}
          </div>
        </section>

        <section>
          <div className="sheet-head">
            <h3>검증 16항</h3>
            <span className="code">VERIFY</span>
            <span className="sp" />
            {verify ? <span className={`score ${verify.passed === verify.total ? 'ok' : 'bad'}`}>{verify.passed}/{verify.total}</span> : <span className="spin" />}
          </div>
          <div className="sheet-body" style={checking ? { opacity: 0.5 } : undefined}>
            {verify ? (
              <div className="checks">
                {groups.map((g) => (
                  <div key={g.name}>
                    <div className="check-group">
                      <span>{g.name}</span>
                      <span className="num">
                        {g.pass}/{g.items.length}
                      </span>
                    </div>
                    {g.items.map((c) => (
                      <div className={`check ${c.pass ? 'ok' : 'bad'}`} key={c.id} title={`기준: ${c.limit}`}>
                        <span className="ic">{c.pass ? '✓' : '✕'}</span>
                        <span className="nm">{c.name}</span>
                        <span className="val">{c.value}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div className="sub">검증 전용 워커가 확인하는 중…</div>
            )}
            <p className="sub" style={{ marginTop: 8 }}>
              배치를 고칠 때마다 검증 전용 작업이 16가지를 처음부터 다시 확인합니다. AI 최적안은 생존 순위 상위 {VET_N}개 중 이 검증을 모두 통과한 첫 설계입니다.
            </p>
          </div>
        </section>

        <section>
          <div className="sheet-head">
            <h3>직접 고쳐 보기</h3>
            <span className="code">EDIT</span>
            <span className="sp" />
            {workDirty ? (
              <button type="button" className="btn small ghost" onClick={() => act().resetWork()}>
                제안안으로 되돌리기
              </button>
            ) : null}
          </div>
          <div className="sheet-body">
            {view === 'B' ? (
              <p className="sub">
                원안은 비교용이라 고칠 수 없습니다. <span className="kbd">P</span>를 눌러 제안안으로 돌아가세요.
              </p>
            ) : (
              <>
                {selFix ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <b>{FIX[selFix.kind].name}</b>
                      <div className="sub num">
                        x {selFix.x.toFixed(1)} · z {selFix.z.toFixed(1)}m · {selFix.rot}°
                      </div>
                    </div>
                    <button type="button" className="btn small" onClick={() => { if (!act().rotateFixture(selFix.id)) say('돌려 놓을 자리가 없습니다'); }}>
                      <span className="kbd">R</span> 회전
                    </button>
                    <button type="button" className="btn small" onClick={() => act().removeFixture(selFix.id)}>
                      삭제
                    </button>
                  </div>
                ) : (
                  <p className="sub" style={{ marginBottom: 8 }}>
                    3D에서 집기를 눌러 고르고, 끌어서 옮깁니다. 0.3m 격자에 맞춰 붙습니다.
                  </p>
                )}
                <div className="sub" style={{ marginBottom: 4 }}>
                  집기 추가
                </div>
                <div className="chips">
                  {ADDABLE[site.biz].map((k) => (
                    <button type="button" className="chip" key={k} onClick={() => { if (!act().addFixture(k)) say(`${josa(FIX[k].name, '을', '를')} 놓을 빈자리가 없습니다`); }}>
                      + {FIX[k].name}
                    </button>
                  ))}
                  <button type="button" className="chip" onClick={() => act().clearSeating()}>
                    {bp.flow === 'browse' ? '진열 모두 치우기' : '좌석 모두 치우기'}
                  </button>
                </div>
                {ops ? (
                  <>
                    <div className="rule" />
                    <div className="opsgrid">
                      <span className="k">피크 인력</span>
                      <div className="seg small">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button type="button" key={n} className={ops.staff === n ? 'on' : ''} onClick={() => act().setOps({ staff: n })}>
                            {n}
                          </button>
                        ))}
                      </div>
                      <span className="k">가격</span>
                      <div className="seg small">
                        {TIER_NAMES.price.map((nm, t) => (
                          <button type="button" key={nm} className={ops.price === t ? 'on' : ''} onClick={() => act().setOps({ price: t as Tier })}>
                            {nm}
                          </button>
                        ))}
                      </div>
                      <span className="k">재료</span>
                      <div className="seg small">
                        {TIER_NAMES.ingredient.map((nm, t) => (
                          <button type="button" key={nm} className={ops.ingredient === t ? 'on' : ''} onClick={() => act().setOps({ ingredient: t as Tier })}>
                            {nm}
                          </button>
                        ))}
                      </div>
                      <span className="k">인테리어</span>
                      <div className="seg small">
                        {TIER_NAMES.interior.map((nm, t) => (
                          <button type="button" key={nm} className={ops.interior === t ? 'on' : ''} onClick={() => act().setOps({ interior: t as Tier })}>
                            {nm}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        </section>
      </aside>
    </div>
  );
}
