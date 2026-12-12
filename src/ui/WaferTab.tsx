// 탭 2 — 1만 가게 웨이퍼. 설계안 500개 × 위기 20종을 한 판에 찍는다.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ACTION_NAME, BIZ, CAUSES, CF, CU, FM, HORIZON, INTENSITY, PREOP_NAME, SCENARIOS, cellF, cellU, famV, scenarioName,
} from '../engine';
import type { BizParams, CellDetail, Projection, SweepResult } from '../engine';
import { int, meters, pad, pct, perMin, secs, won, wonShort } from '../lib/format';
import { N_FAM, N_SCN, cellIndex, runNo, useApp } from '../state/store';
import type { WaferFilter, WaferMode } from '../state/store';
import { C, Dumbbell, Legend, LineChart } from './charts';
import type { DumbRow, Mark, Series } from './charts';
import { STATUS_NAME, StatusTag, designCode, tally, unitName, useSize, useTip } from './common';

const W_COLL = '#1757ac';
const W_MARG = '#338ced';
const W_SURV = '#9dc8f7';
const W_RESC = '#e76624';
const W_PEND = '#2a303b';
const INK = '#e8ebf0';
const INK2 = '#98a1b0';

const MODES: Array<{ id: WaferMode; name: string }> = [
  { id: 'after', name: '제안안 After' },
  { id: 'before', name: '원안 Before' },
  { id: 'delta', name: '구조 Delta' },
  { id: 'strip', name: '500 × 20' },
];

const FILTERS: Array<{ id: WaferFilter; name: string; hint: string }> = [
  { id: 'all', name: '전체', hint: '1만 칸 전부' },
  { id: 'rescued', name: '구조', hint: '원안은 폐업, 제안안은 버틴 칸' },
  { id: 'top', name: '상위 1%', hint: '36개월 누적 손익 상위 100칸' },
  { id: 'choked', name: '동선 정체', hint: '원안이 동선 정체·좌석 부족으로 무너진 칸' },
];

// 구조 Delta 범주
const D_LOST = 0;
const D_HELD = 1;
const D_RESC = 2;
const D_WORSE = 3;
const PENDING = 255;

interface Cats {
  cat: Uint8Array;
  keep: Uint8Array;
  nKeep: number;
}

function categorize(r: SweepResult, mode: WaferMode, filter: WaferFilter): Cats {
  const n = r.F * r.S;
  const cat = new Uint8Array(n).fill(PENDING);
  const keep = new Uint8Array(n);
  let topCut = -Infinity;
  if (filter === 'top') {
    const cums: number[] = [];
    for (let f = 0; f < r.F; f++) {
      if (!r.done[f]) continue;
      for (let s = 0; s < r.S; s++) {
        const i = s * r.F + f;
        if (cellU(r, i, CU.statusA) === 2) cums.push(cellF(r, i, CF.cumA));
      }
    }
    cums.sort((a, b) => b - a);
    topCut = cums[Math.min(cums.length - 1, 99)] ?? Infinity;
  }
  let nKeep = 0;
  for (let f = 0; f < r.F; f++) {
    if (!r.done[f]) continue;
    for (let s = 0; s < r.S; s++) {
      const i = s * r.F + f;
      const b = cellU(r, i, CU.statusB);
      const a = cellU(r, i, CU.statusA);
      if (mode === 'before') cat[i] = b;
      else if (mode === 'delta') cat[i] = b === 0 ? (a > 0 ? D_RESC : D_LOST) : a === 0 ? D_WORSE : D_HELD;
      else cat[i] = a;
      let k = 1;
      if (filter === 'rescued') k = b === 0 && a > 0 ? 1 : 0;
      else if (filter === 'top') k = a === 2 && cellF(r, i, CF.cumA) >= topCut ? 1 : 0;
      else if (filter === 'choked') {
        const c = cellU(r, i, CU.causeB);
        k = b === 0 && (c === 5 || c === 6) ? 1 : 0;
      }
      keep[i] = k;
      nKeep += k;
    }
  }
  return { cat, keep, nKeep };
}

interface Geo {
  strip: boolean;
  ml: number;
  mt: number;
  cw: number;
  ch: number;
  gap: number;
  w: number;
  h: number;
}

function geometry(w: number, h: number, strip: boolean): Geo {
  if (strip) {
    const ml = 78;
    const mt = 24;
    const gap = 5;
    const cw = Math.max(1, (w - ml - 12 - 4 * gap) / N_FAM);
    const ch = Math.max(6, Math.min(26, Math.floor((h - mt - 10) / N_SCN)));
    return { strip, ml, mt, cw, ch, gap, w, h };
  }
  const labelW = 104;
  const mt = 24;
  // 판을 가득 채우되 칸이 너무 납작해지지 않게 가로는 세로의 2.4배까지만 늘린다
  const ch = Math.max(2, Math.floor((h - mt - 10 - 4 * 5) / 100));
  const cw = Math.max(2, Math.min(Math.floor((w - labelW - 12) / 100), Math.round(ch * 2.4)));
  // 칸은 정수 픽셀이라 자투리가 남는다 — 세로 자투리는 유형 사이 간격으로, 가로 자투리는 양쪽 여백으로 나눈다
  const spareY = h - mt - 10 - 100 * ch - 4 * 5;
  const gap = 5 + Math.max(0, Math.min(18, Math.floor(spareY / 4)));
  const spareX = w - labelW - 12 - 100 * cw;
  const ml = labelW + Math.max(0, Math.floor(spareX / 2));
  return { strip, ml, mt, cw, ch, gap, w, h };
}

/** 셀 (f, scn) → 왼쪽 위 좌표 */
function cellXY(g: Geo, f: number, scn: number): [number, number] {
  const arch = Math.floor(f / 100);
  if (g.strip) return [g.ml + f * g.cw + arch * g.gap, g.mt + scn * g.ch];
  return [g.ml + (f % 100) * g.cw, g.mt + (arch * 20 + scn) * g.ch + arch * g.gap];
}

function hitCell(g: Geo, px: number, py: number): { f: number; scn: number } | null {
  if (g.strip) {
    const scn = Math.floor((py - g.mt) / g.ch);
    if (scn < 0 || scn >= N_SCN) return null;
    const block = 100 * g.cw + g.gap;
    const arch = Math.floor((px - g.ml) / block);
    if (arch < 0 || arch > 4) return null;
    const k = Math.floor((px - g.ml - arch * block) / g.cw);
    if (k < 0 || k >= 100) return null;
    return { f: arch * 100 + k, scn };
  }
  const col = Math.floor((px - g.ml) / g.cw);
  if (col < 0 || col >= 100) return null;
  const band = 20 * g.ch + g.gap;
  const arch = Math.floor((py - g.mt) / band);
  if (arch < 0 || arch > 4) return null;
  const scn = Math.floor((py - g.mt - arch * band) / g.ch);
  if (scn < 0 || scn >= N_SCN) return null;
  return { f: arch * 100 + col, scn };
}

function setupCanvas(cv: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D | null {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  if (cv.width !== W || cv.height !== H) {
    cv.width = W;
    cv.height = H;
  }
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

function drawBase(ctx: CanvasRenderingContext2D, g: Geo, cats: Cats | null, mode: WaferMode, bp: BizParams, unit: string): void {
  ctx.font = '11px "Pretendard Variable", Pretendard, sans-serif';
  ctx.textBaseline = 'middle';
  // 축 이름표
  if (g.strip) {
    ctx.textAlign = 'right';
    for (let s = 0; s < N_SCN; s++) {
      ctx.fillStyle = INK2;
      ctx.fillText(SCENARIOS[s]!.short, g.ml - 8, g.mt + s * g.ch + g.ch / 2);
    }
    ctx.textAlign = 'left';
    for (let a = 0; a < 5; a++) {
      ctx.fillStyle = INK2;
      ctx.fillText(`${'ABCDE'[a]} ${bp.archNames[a] ?? ''}`, g.ml + a * (100 * g.cw + g.gap), 11);
    }
  } else {
    ctx.textAlign = 'right';
    for (let a = 0; a < 5; a++) {
      const y0 = g.mt + a * (20 * g.ch + g.gap);
      const mid = y0 + 10 * g.ch;
      ctx.fillStyle = INK;
      ctx.font = '600 11.5px "Pretendard Variable", Pretendard, sans-serif';
      ctx.fillText(`${'ABCDE'[a]} · ${bp.archNames[a] ?? ''}`, g.ml - 10, mid - 7);
      ctx.fillStyle = INK2;
      ctx.font = '10.5px "JetBrains Mono Variable", monospace';
      ctx.fillText('SCN 01→20 ↓', g.ml - 10, mid + 8);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = INK2;
    ctx.font = '11px "Pretendard Variable", Pretendard, sans-serif';
    ctx.fillText(`${unit} 밀도 낮음`, g.ml, 11);
    ctx.textAlign = 'right';
    ctx.fillText(`${unit} 밀도 높음 →`, g.ml + 100 * g.cw, 11);
  }

  const cw = g.cw;
  const ch = g.ch;
  const gapX = g.strip ? 0 : cw >= 4 ? 1 : 0.5;
  const gapY = ch >= 4 ? 1 : 0.5;
  const dotW = Math.max(g.strip ? cw : 1.4, cw * 0.36);
  const dotH = Math.max(1.4, ch * 0.36);
  const insX = g.strip ? 0 : Math.max(0.6, cw * 0.16);
  const insY = Math.max(0.6, ch * 0.16);
  for (let f = 0; f < N_FAM; f++) {
    for (let s = 0; s < N_SCN; s++) {
      const i = cellIndex(f, s);
      const c = cats ? cats.cat[i]! : PENDING;
      const [x, y] = cellXY(g, f, s);
      if (c === PENDING) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = W_PEND;
        ctx.fillRect(x + cw / 2 - 0.5, y + ch / 2 - 0.5, 1, 1);
        continue;
      }
      ctx.globalAlpha = cats!.keep[i] ? 1 : 0.16;
      if (mode === 'delta') {
        if (c === D_RESC) {
          ctx.fillStyle = W_RESC;
          ctx.fillRect(x, y, cw - gapX, ch - gapY);
        } else if (c === D_HELD) {
          ctx.fillStyle = W_MARG;
          ctx.globalAlpha *= 0.55;
          ctx.fillRect(x + insX, y + insY, cw - gapX - 2 * insX, ch - gapY - 2 * insY);
        } else if (c === D_WORSE) {
          ctx.strokeStyle = INK;
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, y + 0.5, cw - gapX - 1, ch - gapY - 1);
        } else {
          ctx.fillStyle = W_COLL;
          ctx.fillRect(x + (cw - gapX - dotW) / 2, y + (ch - gapY - dotH) / 2, dotW, dotH);
        }
      } else if (c === 2) {
        ctx.fillStyle = W_SURV;
        ctx.fillRect(x, y, cw - gapX, ch - gapY);
      } else if (c === 1) {
        ctx.fillStyle = W_MARG;
        ctx.fillRect(x + insX, y + insY, cw - gapX - 2 * insX, ch - gapY - 2 * insY);
      } else {
        ctx.fillStyle = W_COLL;
        ctx.fillRect(x + (cw - gapX - dotW) / 2, y + (ch - gapY - dotH) / 2, dotW, dotH);
      }
    }
  }
  ctx.globalAlpha = 1;
}

function drawOverlay(ctx: CanvasRenderingContext2D, g: Geo, sel: { f: number; scn: number } | null, hover: { f: number; scn: number } | null): void {
  const box = (c: { f: number; scn: number }, color: string, lw: number, guide: boolean): void => {
    const [x, y] = cellXY(g, c.f, c.scn);
    const w = Math.max(g.cw, 3);
    if (guide) {
      ctx.strokeStyle = 'rgba(232,235,240,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(g.ml - 6, y + g.ch / 2);
      ctx.lineTo(x - 3, y + g.ch / 2);
      ctx.moveTo(x + g.cw / 2, g.mt - 4);
      ctx.lineTo(x + g.cw / 2, y - 3);
      ctx.stroke();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.strokeRect(x - 1.5 - (w - g.cw) / 2, y - 1.5, w + 2, g.ch + 2);
  };
  if (hover && !(sel && hover.f === sel.f && hover.scn === sel.scn)) box(hover, 'rgba(255,255,255,0.75)', 1, false);
  if (sel) box(sel, '#ffffff', 2, true);
}

function WaferCanvas() {
  const result = useApp((s) => s.sweep.result);
  const rev = useApp((s) => s.sweep.rev);
  const mode = useApp((s) => s.waferMode);
  const filter = useApp((s) => s.waferFilter);
  const sel = useApp((s) => s.sel);
  const biz = useApp((s) => s.site.biz);
  const select = useApp((s) => s.select);
  const setTouring = useApp((s) => s.setTouring);
  const scouting = useApp((s) => s.scouting);
  const [ref, size] = useSize<HTMLDivElement>();
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ f: number; scn: number } | null>(null);
  const { tip, show, hide } = useTip();
  const bp = BIZ[biz];

  const geo = useMemo(() => geometry(size.w, size.h, mode === 'strip'), [size.w, size.h, mode]);
  // rev가 바뀌면 같은 배열이라도 다시 센다
  const cats = useMemo(() => (result ? categorize(result, mode, filter) : null), [result, rev, mode, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const cv = baseRef.current;
    if (!cv || size.w < 10) return;
    const ctx = setupCanvas(cv, size.w, size.h);
    if (ctx) drawBase(ctx, geo, cats, mode, bp, unitName(biz));
  }, [geo, cats, mode, bp, biz, size.w, size.h]);

  useEffect(() => {
    const cv = overRef.current;
    if (!cv || size.w < 10) return;
    const ctx = setupCanvas(cv, size.w, size.h);
    if (ctx) drawOverlay(ctx, geo, result ? sel : null, hover);
  }, [geo, sel, hover, result, size.w, size.h]);

  const describe = (c: { f: number; scn: number }): ReactNode => {
    if (!result) return null;
    const i = cellIndex(c.f, c.scn);
    const sc = SCENARIOS[c.scn]!;
    const head = (
      <>
        <div className="th">STORE RUN #{pad(runNo(c.f, c.scn), 5)}</div>
        <div style={{ fontWeight: 650 }}>
          {designCode(c.f)} {bp.archNames[Math.floor(c.f / 100)]} · {sc.code} {scenarioName(sc, bp)}
        </div>
      </>
    );
    if (!result.done[c.f]) return <>{head}<div className="th">아직 계산 전</div></>;
    const b = cellU(result, i, CU.statusB);
    const a = cellU(result, i, CU.statusA);
    return (
      <>
        {head}
        <div className="tr">
          <span>원안</span>
          <span>
            {STATUS_NAME[b]}
            {b === 0 ? ` ${cellU(result, i, CU.monthB)}개월째` : ` ${wonShort(cellF(result, i, CF.cumB), true)}`}
          </span>
        </div>
        <div className="tr">
          <span>제안안</span>
          <span>
            {STATUS_NAME[a]}
            {a === 0 ? ` ${cellU(result, i, CU.monthA)}개월째` : ` ${wonShort(cellF(result, i, CF.cumA), true)}`}
          </span>
        </div>
      </>
    );
  };

  const onMove = (e: React.MouseEvent): void => {
    const r = e.currentTarget.getBoundingClientRect();
    const c = hitCell(geo, e.clientX - r.left, e.clientY - r.top);
    setHover((p) => (p?.f === c?.f && p?.scn === c?.scn ? p : c));
    if (c && result) show(e, describe(c));
    else hide();
  };

  const onKey = (e: React.KeyboardEvent): void => {
    if (!result) return;
    const strip = mode === 'strip';
    let { f, scn } = sel;
    const k = f % 100;
    const arch = Math.floor(f / 100);
    if (e.key === 'ArrowLeft') f = strip ? Math.max(0, f - 1) : arch * 100 + Math.max(0, k - 1);
    else if (e.key === 'ArrowRight') f = strip ? Math.min(N_FAM - 1, f + 1) : arch * 100 + Math.min(99, k + 1);
    else if (e.key === 'ArrowUp') {
      if (scn > 0) scn -= 1;
      else if (!strip && arch > 0) {
        f -= 100;
        scn = N_SCN - 1;
      }
    } else if (e.key === 'ArrowDown') {
      if (scn < N_SCN - 1) scn += 1;
      else if (!strip && arch < 4) {
        f += 100;
        scn = 0;
      }
    } else return;
    e.preventDefault();
    setTouring(false);
    select(f, scn);
  };

  return (
    <div className="plate-body" ref={ref}>
      <canvas ref={baseRef} aria-hidden="true" />
      <canvas
        ref={overRef}
        tabIndex={0}
        role="application"
        aria-label="1만 시나리오 웨이퍼. 화살표 키로 칸을 옮깁니다."
        onMouseMove={onMove}
        onMouseLeave={() => {
          setHover(null);
          hide();
        }}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const c = hitCell(geo, e.clientX - r.left, e.clientY - r.top);
          if (c && result) {
            setTouring(false);
            select(c.f, c.scn);
          }
        }}
        onKeyDown={onKey}
      />
      {!result && (
        <div className="empty onplate">
          <div>
            <h2>{scouting ? '업종을 고르는 중입니다' : '아직 돌리지 않았습니다'}</h2>
            <p>{scouting ? '정찰이 끝나면 추천 업종으로 1만 회 개업을 시작합니다.' : '위의 ‘1만 번 열어 보기’를 누르면 설계안 500개 × 위기 20종이 이 판에 찍힙니다.'}</p>
          </div>
        </div>
      )}
      {tip}
    </div>
  );
}

function PlateLegend({ mode, nKeep, filter }: { mode: WaferMode; nKeep: number | null; filter: WaferFilter }) {
  const dot = (color: string, small = false, ring = false): ReactNode => (
    <i className={`dot${small ? ' small' : ''}`} style={ring ? { border: `1px solid ${INK}`, background: 'transparent' } : { background: color }} />
  );
  return (
    <div className="plate-foot">
      {mode === 'delta' ? (
        <>
          <span className="lg">{dot(W_RESC)}구조됨 — 원안 폐업 → 제안안 생존·위태</span>
          <span className="lg">{dot(W_MARG)}둘 다 버팀</span>
          <span className="lg">{dot(W_COLL, true)}둘 다 폐업</span>
          <span className="lg">{dot('', false, true)}제안안만 폐업</span>
        </>
      ) : (
        <>
          <span className="lg">{dot(W_SURV)}생존 — 36개월 흑자로 버팀</span>
          <span className="lg">{dot(W_MARG)}위태 — 버텼지만 마지막 1년 적자</span>
          <span className="lg">{dot(W_COLL, true)}폐업 — 운영자금 소진</span>
        </>
      )}
      <span style={{ flex: 1 }} />
      {filter !== 'all' && nKeep !== null ? <span className="mono">필터에 걸린 칸 {int(nKeep)}</span> : null}
      <span>{mode === 'strip' ? '가로 = 설계안 500개 · 세로 = 위기 20종' : '가로 = 밀도 순 설계안 100개 · 세로 = 배치 유형 5 × 위기 20종'}</span>
    </div>
  );
}

function Tiles() {
  const sweep = useApp((s) => s.sweep);
  const st = sweep.stats;
  const total = N_FAM * N_SCN;
  const cells = st?.cells ?? 0;
  const p = (v: number): string => (cells > 0 ? pct(v / cells, 1) : '—');
  return (
    <div className="tiles">
      <div className="tile">
        <div className="cap">병렬 실행</div>
        <div className="big">
          {int(cells)}
          <small>/ {int(total)}</small>
        </div>
        <div className="foot">
          {sweep.phase === 'running' ? `워커 ${sweep.workers}개가 도는 중…` : sweep.phase === 'done' ? `설계안 500 × 위기 20 · ${(sweep.ms / 1000).toFixed(1)}초` : '설계안 500 × 위기 20'}
        </div>
      </div>
      <div className="tile accent">
        <div className="cap">제안안 생존 (After)</div>
        <div className="big">
          {st ? int(st.survA) : '—'}
          <small>{st ? p(st.survA) : ''}</small>
        </div>
        <div className="foot">{st ? `위태 ${int(st.margA)} · 폐업 ${int(st.collA)}` : '설계자 에이전트가 손본 뒤'}</div>
      </div>
      <div className="tile gray">
        <div className="cap">원안 생존 (Before)</div>
        <div className="big">
          {st ? int(st.survB) : '—'}
          <small>{st ? p(st.survB) : ''}</small>
        </div>
        <div className="foot">{st ? `위태 ${int(st.margB)} · 폐업 ${int(st.collB)}` : '손대지 않은 첫 설계'}</div>
      </div>
      <div className="tile resc">
        <div className="cap">구조된 가게 (Rescued)</div>
        <div className="big">
          {st ? `+${int(st.rescued)}` : '—'}
          <small>{st ? p(st.rescued) : ''}</small>
        </div>
        <div className="foot">{st ? (st.worsened > 0 ? `반대로 나빠진 칸 ${int(st.worsened)}` : '원안 폐업 → 제안안 생존·위태') : '원안 폐업 → 제안안 생존·위태'}</div>
      </div>
    </div>
  );
}

// ───────────────────────── 오른쪽: STORE RUN ─────────────────────────

function cumSeries(p: Projection): Array<number | null> {
  const out: Array<number | null> = new Array<number | null>(HORIZON + 1).fill(null);
  if (!p.funding.feasible) return out;
  out[0] = -p.funding.capex.sunk;
  for (const r of p.rows ?? []) out[r.t] = r.cum;
  return out;
}

function diagnose(d: CellDetail): ReactNode {
  const { before: b, after: a } = d;
  const cause = (p: Projection): string => CAUSES[p.cause] ?? '';
  let first: ReactNode;
  if (b.status === 0) {
    first = !b.funding.feasible ? (
      <>원안은 <b>예산 안에서 개업 자체가 안 됩니다</b>(초기 투자가 예산과 대출 한도를 넘음).</>
    ) : (
      <>원안은 <b>{cause(b)}</b> 탓에 개업 <b>{b.collapseMonth}개월째</b> 운영자금이 바닥났습니다.</>
    );
  } else if (b.status === 1) {
    first = <>원안은 36개월을 버티긴 했지만 마지막 1년이 적자입니다(가장 큰 부담: <b>{cause(b)}</b>).</>;
  } else {
    first = <>원안도 이 위기를 넘겼습니다(36개월 누적 {won(b.cum36, { sign: true })}).</>;
  }
  let second: ReactNode;
  if (a.status === 2) {
    second = (
      <>
        제안안은 같은 위기를 맞고도 <b>36개월 누적 {won(a.cum36, { sign: true })}</b>로 살아남았습니다.{' '}
        {a.bep > 0 ? <>투자금 회수는 <b>{a.bep}개월째</b>.</> : <>다만 36개월 안에 초기 투자를 다 회수하지는 못합니다.</>}
      </>
    );
  } else if (a.status === 1) {
    second = <>제안안도 버티긴 하지만 <b>위태</b>합니다 — 마지막 1년 월평균 {won(a.avgNet12, { sign: true })}. 남은 부담은 <b>{cause(a)}</b>.</>;
  } else {
    second = (
      <>
        제안안도 <b>{a.collapseMonth}개월째</b> 무너졌습니다(<b>{cause(a)}</b>). 이 입지·예산에서 이 위기는 배치와 운영만으로 막기 어렵다는 뜻입니다.
      </>
    );
  }
  return (
    <p className="diag">
      {first} {second}
    </p>
  );
}

function RunPanel() {
  const sel = useApp((s) => s.sel);
  const detail = useApp((s) => s.detail);
  const result = useApp((s) => s.sweep.result);
  const rev = useApp((s) => s.sweep.rev);
  const stats = useApp((s) => s.sweep.stats);
  const site = useApp((s) => s.site);
  const touring = useApp((s) => s.touring);
  const setTouring = useApp((s) => s.setTouring);
  const setTab = useApp((s) => s.setTab);
  const select = useApp((s) => s.select);
  const pickBest = useApp((s) => s.pickBest);
  const ranks = useApp((s) => s.sweep.ranks);
  const bp = BIZ[site.biz];
  const scn = SCENARIOS[sel.scn]!;
  const d = detail && detail.f === sel.f && detail.scn === sel.scn ? detail : null;
  const famDone = !!result && result.done[sel.f] === 1;
  const rank = ranks.findIndex((r) => r.f === sel.f);

  const chart = useMemo(() => {
    if (!d) return null;
    const series: Series[] = [
      { key: 'calm', name: '위기 없음', color: C.calm, values: cumSeries(d.calm), width: 1.5, end: false },
      { key: 'before', name: '원안', color: C.before, values: cumSeries(d.before), dash: true, end: true },
      { key: 'after', name: '제안안', color: C.after, values: cumSeries(d.after), end: true },
    ];
    const marks: Mark[] = [];
    if (d.scn !== 0) marks.push({ x: d.atkA.onset, label: `위기 ${d.atkA.onset}개월`, color: C.crit });
    if (d.after.bep > 0) {
      const v = d.after.rows?.[d.after.bep - 1]?.cum;
      if (v !== undefined) marks.push({ x: d.after.bep, y: v, label: `회수 ${d.after.bep}개월`, color: C.after });
    }
    if (d.before.status === 0 && d.before.funding.feasible) {
      const v = d.before.rows?.[d.before.collapseMonth - 1]?.cum;
      if (v !== undefined) marks.push({ x: d.before.collapseMonth, y: v, label: '폐업', color: C.ink3 });
    }
    return { series, marks };
  }, [d]);

  const scnRows: DumbRow[] = useMemo(
    () =>
      stats
        ? SCENARIOS.map((s, k) => {
            const r = stats.byScn[k]!;
            return { key: String(k), label: s.short, sub: `${s.code} ${scenarioName(s, bp)}`, a: r.n > 0 ? r.survB / r.n : 0, b: r.n > 0 ? r.survA / r.n : 0 };
          })
        : [],
    [stats, bp],
  );

  const famStrip = useMemo(() => {
    if (!result || !famDone) return null;
    return SCENARIOS.map((_, s) => ({ a: cellU(result, cellIndex(sel.f, s), CU.statusA), b: cellU(result, cellIndex(sel.f, s), CU.statusB) }));
  }, [result, famDone, sel.f, rev]); // eslint-disable-line react-hooks/exhaustive-deps

  const fv = (field: number): number => (result && famDone ? famV(result, sel.f, field) : NaN);
  const unit = unitName(site.biz);

  return (
    <aside className="runpanel">
      <section>
        <div className="cap">
          <span className="code">STORE RUN</span>
          {rank === 0 ? <span className="chip blue">AI BEST</span> : rank > 0 ? <span className="sub">설계안 순위 {rank + 1}위 / 500</span> : null}
        </div>
        <div className="run-id">#{pad(runNo(sel.f, sel.scn), 5)}</div>
        <div style={{ marginTop: 2 }}>
          <b>{designCode(sel.f)}</b> {bp.archNames[Math.floor(sel.f / 100)]} <span className="sub">× {scn.code} {scenarioName(scn, bp)}</span>
        </div>
        {d ? (
          <div className="verdict">
            <div>
              <div className="who">원안 Before</div>
              <StatusTag s={d.before.status} month={d.before.collapseMonth} />
              <div className="num" style={{ fontSize: 12 }}>{d.before.status === 0 ? '—' : won(d.before.cum36, { sign: true })}</div>
            </div>
            <div className="arrow">→</div>
            <div className="after">
              <div className="who">제안안 After</div>
              <StatusTag s={d.after.status} month={d.after.collapseMonth} />
              <div className="num" style={{ fontSize: 12 }}>{d.after.status === 0 ? '—' : won(d.after.cum36, { sign: true })}</div>
            </div>
          </div>
        ) : (
          <div className="sub" style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="spin" /> 이 칸의 36개월을 다시 펼치는 중…
          </div>
        )}
        <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
          <button type="button" className="btn small primary" onClick={() => setTab(0)} title="이 설계안을 3D로 엽니다">
            3D로 보기
          </button>
          <button type="button" className={`btn small${touring ? ' on' : ''}`} onClick={() => setTouring(!touring)} disabled={!result} title="구조된 가게를 차례로 보여 줍니다">
            {touring ? '투어 멈춤' : 'Tour 10K'}
          </button>
          <button type="button" className="btn small" onClick={pickBest} disabled={ranks.length === 0}>
            AI BEST로
          </button>
        </div>
      </section>

      <section>
        <div className="cap" style={{ marginBottom: 4 }}>위기 조건 · {scn.group}</div>
        <div style={{ fontSize: 12.5 }}>{scn.desc}</div>
        {d && d.scn !== 0 ? (
          <div className="sub" style={{ marginTop: 4 }}>
            파산 에이전트가 고른 시점: 개업 <b style={{ color: C.ink }}>{d.atkA.onset}개월째</b> · 강도 ×{INTENSITY[INTENSITY.length - 1]}
            {d.atkB.onset !== d.atkA.onset ? ` (원안에는 ${d.atkB.onset}개월째)` : ''}
          </div>
        ) : null}
        {famStrip ? (
          <>
            <div className="cap" style={{ margin: '10px 0 4px' }}>이 설계안의 위기 20종 (제안안)</div>
            <div className="strip20">
              {famStrip.map((c, s) => (
                <button
                  type="button"
                  key={s}
                  className={`s${c.a}${s === sel.scn ? ' cur' : ''}`}
                  title={`${SCENARIOS[s]!.code} ${scenarioName(SCENARIOS[s]!, bp)} — 원안 ${STATUS_NAME[c.b]} → 제안안 ${STATUS_NAME[c.a]}`}
                  aria-label={`${scenarioName(SCENARIOS[s]!, bp)}: ${STATUS_NAME[c.a]}`}
                  onClick={() => {
                    setTouring(false);
                    select(sel.f, s);
                  }}
                />
              ))}
            </div>
          </>
        ) : null}
      </section>

      {d && chart ? (
        <>
          <section>
            <div className="cap" style={{ marginBottom: 6 }}>36개월 누적 손익 (초기 투자 차감)</div>
            <LineChart
              series={chart.series}
              marks={chart.marks}
              height={190}
              zero
              yFmt={(v) => wonShort(v)}
              xFmt={(i) => (i === 0 ? '개업' : `${i}개월`)}
              xTicks={[0, 6, 12, 18, 24, 30, 36]}
              xTickFmt={(i) => (i === 0 ? '개업' : String(i))}
              ariaLabel="36개월 누적 손익: 원안, 제안안, 위기 없음"
            />
            <div style={{ marginTop: 6 }}>
              <Legend items={[{ name: '제안안', color: C.after }, { name: '원안', color: C.before, dash: true }, { name: '위기가 없었다면(제안안)', color: C.calm }]} />
            </div>
          </section>

          <section>
            <div className="cap" style={{ marginBottom: 6 }}>진단</div>
            {diagnose(d)}
            <table className="tbl" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th />
                  <th>원안</th>
                  <th>제안안</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="txt">피크 유입 / 처리 용량</td>
                  <td>{perMin(d.m.peakB)} / {perMin(d.m.capB)}명·분</td>
                  <td>{perMin(d.m.peakA)} / {perMin(d.m.capA)}명·분</td>
                </tr>
                <tr>
                  <td className="txt">피크 평균 대기</td>
                  <td>{secs(d.m.waitB)}</td>
                  <td>{secs(d.m.waitA)}</td>
                </tr>
                <tr>
                  <td className="txt">{unit} · 피크 인력</td>
                  <td>{famDone ? `${int(fv(FM.seatsB))} · ${int(fv(FM.staffB))}명` : `— · ${d.raw.ops.staff}명`}</td>
                  <td>{famDone ? `${int(fv(FM.seatsA))} · ${int(fv(FM.staffA))}명` : `— · ${d.prop.ops.staff}명`}</td>
                </tr>
                {famDone ? (
                  <tr>
                    <td className="txt">가장 좁은 통로</td>
                    <td>{meters(fv(FM.aisleB))}</td>
                    <td>{meters(fv(FM.aisleA))}</td>
                  </tr>
                ) : null}
                <tr>
                  <td className="txt">월 순익(마지막 12개월)</td>
                  <td>{won(d.before.avgNet12, { sign: true, unit: false })}</td>
                  <td>{won(d.after.avgNet12, { sign: true, unit: false })}</td>
                </tr>
                <tr>
                  <td className="txt">현금 최저점</td>
                  <td>{won(d.before.minCash, { unit: false })}</td>
                  <td>{won(d.after.minCash, { unit: false })}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section>
            <div className="cap" style={{ marginBottom: 4 }}>두 에이전트의 수 — {d.rounds > 0 ? `${d.rounds}라운드 대응` : '추가 대응 없음'}</div>
            <ul className="timeline">
              {tally(d.preOps).map((p) => (
                <li key={`pre-${p.id}`}>
                  <span className="when">개업 전</span>
                  <span>
                    {PREOP_NAME[p.id]}
                    {p.n > 1 ? ` ×${p.n}` : ''}
                  </span>
                  <span className="cost">설계자</span>
                </li>
              ))}
              {d.preOps.length === 0 ? (
                <li>
                  <span className="when">개업 전</span>
                  <span className="sub">손댈 곳 없음 — 원안 그대로</span>
                  <span className="cost">설계자</span>
                </li>
              ) : null}
              {d.scn !== 0 ? (
                <li>
                  <span className="when">{d.atkA.onset}개월</span>
                  <span className="atk">{scenarioName(scn, bp)} 발생</span>
                  <span className="cost">파산</span>
                </li>
              ) : null}
              {d.acts.map((a, k) => (
                <li key={`act-${k}`}>
                  <span className="when">{a.t}개월</span>
                  <span>{ACTION_NAME[a.act]}</span>
                  <span className="cost">{a.cost > 0 ? `비용 ${int(a.cost)}만` : '설계자'}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      {scnRows.length > 0 ? (
        <section>
          <div className="cap" style={{ marginBottom: 4 }}>위기별 생존율 — 설계안 500개 전체</div>
          <Dumbbell
            rows={scnRows}
            fmt={(v) => pct(v)}
            current={String(sel.scn)}
            onPick={(k) => {
              setTouring(false);
              select(sel.f, Number(k));
            }}
            ariaLabel="위기 20종별 생존율: 원안과 제안안"
          />
          <div style={{ marginTop: 6 }}>
            <Legend items={[{ name: '원안', color: C.before, box: true }, { name: '제안안', color: C.after, box: true }]} />
          </div>
        </section>
      ) : null}
    </aside>
  );
}

/** 구조된 가게를 차례로 돌아본다 */
function useTour(): void {
  const touring = useApp((s) => s.touring);
  const result = useApp((s) => s.sweep.result);
  const phase = useApp((s) => s.sweep.phase);
  useEffect(() => {
    if (!touring || !result) return;
    const stops: Array<{ f: number; scn: number; gain: number }> = [];
    for (let f = 0; f < result.F; f++) {
      if (!result.done[f]) continue;
      for (let s = 1; s < result.S; s++) {
        const i = s * result.F + f;
        if (cellU(result, i, CU.statusB) === 0 && cellU(result, i, CU.statusA) === 2) stops.push({ f, scn: s, gain: cellF(result, i, CF.cumA) });
      }
    }
    stops.sort((a, b) => b.gain - a.gain);
    // 같은 설계안만 보지 않도록 설계안당 한 칸씩
    const seen = new Set<number>();
    const list = stops.filter((c) => (seen.has(c.f) ? false : (seen.add(c.f), true))).slice(0, 40);
    if (list.length === 0) {
      useApp.getState().setTouring(false);
      return;
    }
    let k = 0;
    const step = (): void => {
      const c = list[k % list.length]!;
      k += 1;
      useApp.getState().select(c.f, c.scn);
    };
    step();
    const id = setInterval(step, 2600);
    return () => clearInterval(id);
  }, [touring, result, phase]);
}

export function WaferTab() {
  const mode = useApp((s) => s.waferMode);
  const filter = useApp((s) => s.waferFilter);
  const setMode = useApp((s) => s.setWaferMode);
  const setFilter = useApp((s) => s.setWaferFilter);
  const startSweep = useApp((s) => s.startSweep);
  const result = useApp((s) => s.sweep.result);
  const rev = useApp((s) => s.sweep.rev);
  const phase = useApp((s) => s.sweep.phase);
  useTour();
  const nKeep = useMemo(() => (result && filter !== 'all' ? categorize(result, mode, filter).nKeep : null), [result, rev, mode, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="wafer-tab">
      <div className="wafer-main">
        <Tiles />
        <div className="plate">
          <div className="plate-head">
            <h3>1만 시나리오 웨이퍼</h3>
            <span className="mono" style={{ fontSize: 10.5, color: INK2 }}>
              {mode === 'strip' ? '500 × 20' : '100 × 100'}
            </span>
            <span className="sp" />
            <div className="seg dark small" role="group" aria-label="보기">
              {MODES.map((m) => (
                <button type="button" key={m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)}>
                  {m.name}
                </button>
              ))}
            </div>
            <div className="seg dark small" role="group" aria-label="필터">
              {FILTERS.map((f) => (
                <button type="button" key={f.id} className={filter === f.id ? 'on' : ''} onClick={() => setFilter(f.id)} title={f.hint}>
                  {f.name}
                </button>
              ))}
            </div>
            <button type="button" className="btn dark small" onClick={() => startSweep(true)} disabled={phase === 'running'} title="설계안 표본과 난수 시드를 바꿔 처음부터 다시 돌립니다">
              Re-Sweep
            </button>
          </div>
          <WaferCanvas />
          <PlateLegend mode={mode} nKeep={nKeep} filter={filter} />
        </div>
      </div>
      <RunPanel />
    </div>
  );
}
