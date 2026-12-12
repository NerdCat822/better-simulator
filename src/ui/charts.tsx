// 작은 SVG 차트 모음. 색은 마지막에: 제안안 = 청색, 원안 = 흑연, 축·격자는 물러나 있게.
// 모든 차트는 마우스를 올리면 값을 보여 주고, 계열이 둘 이상이면 범례가 붙는다.
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useSize, useTip } from './common';

export const C = {
  after: '#257de0',
  before: '#8a8f98',
  calm: '#a9c9f1',
  orange: '#f47230',
  ink: '#16181d',
  ink3: '#6f7580',
  rule: '#dcd8ce',
  good: '#0aac23',
  crit: '#dc3c3d',
  sheet: '#fbfaf7',
} as const;

/** 보기 좋은 눈금 */
export function niceTicks(lo: number, hi: number, count = 4, whole = false): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0];
  if (hi - lo < 1e-9) {
    hi = lo + 1;
  }
  const raw = (hi - lo) / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let step = (norm >= 5 ? 10 : norm >= 2.5 ? 5 : norm >= 1.5 ? 2.5 : norm >= 1 ? 2 : 1) * mag;
  // 사람 수처럼 낱개로 세는 값은 눈금도 정수로
  if (whole) step = Math.max(1, Math.ceil(step - 1e-9));
  const out: number[] = [];
  const start = Math.ceil(lo / step - 1e-9) * step;
  for (let v = start; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

export interface Series {
  key: string;
  name: string;
  color: string;
  values: ArrayLike<number | null>;
  dash?: boolean;
  width?: number;
  /** 배경처럼 깔리는 선(범례·끝 이름표 없음, 가까이 가면 강조) */
  muted?: boolean;
  /** 끝점에 이름표 */
  end?: boolean;
  /** 툴팁에 붙일 덧말 */
  note?: string;
}

export interface Mark {
  x: number;
  label: string;
  color?: string;
  /** 점을 찍을 y (없으면 세로선) */
  y?: number;
}

export interface LineChartProps {
  series: Series[];
  height: number;
  yFmt: (v: number) => string;
  xFmt: (i: number) => string;
  xTicks: number[];
  xTickFmt?: (i: number) => string;
  zero?: boolean;
  marks?: Mark[];
  bands?: Array<{ x0: number; x1: number }>;
  yMin?: number;
  yMax?: number;
  /** 눈금을 정수로만 */
  yWhole?: boolean;
  padRight?: number;
  padLeft?: number;
  ariaLabel: string;
  onPick?: (key: string) => void;
}

const val = (s: Series, i: number): number | null => {
  const v = s.values[i];
  return v === null || v === undefined || Number.isNaN(v) ? null : v;
};

export function LineChart(props: LineChartProps) {
  const { series, height, yFmt, xFmt, xTicks, zero, marks = [], bands = [], ariaLabel, onPick } = props;
  const [ref, size] = useSize<HTMLDivElement>();
  const { tip, show, hide } = useTip();
  const [hover, setHover] = useState<{ i: number; key: string | null } | null>(null);
  const n = series.reduce((m, s) => Math.max(m, s.values.length), 0);
  const hasEnd = series.some((s) => s.end);
  const padL = props.padLeft ?? 44;
  const padR = props.padRight ?? (hasEnd ? 62 : 10);
  // 세로 표시선의 이름표는 그림 위 여백에 둔다 — 선과 겹치지 않게
  const hasVMark = marks.some((m) => m.y === undefined);
  const padT = hasVMark ? 18 : 8;
  const padB = 20;
  const W = Math.max(120, size.w);
  const H = height;
  const pw = W - padL - padR;
  const ph = H - padT - padB;

  const [lo, hi] = useMemo(() => {
    let a = Infinity;
    let b = -Infinity;
    for (const s of series) {
      for (let i = 0; i < s.values.length; i++) {
        const v = val(s, i);
        if (v === null) continue;
        if (v < a) a = v;
        if (v > b) b = v;
      }
    }
    if (!Number.isFinite(a)) {
      a = 0;
      b = 1;
    }
    if (zero) {
      a = Math.min(a, 0);
      b = Math.max(b, 0);
    }
    if (props.yMin !== undefined) a = props.yMin;
    if (props.yMax !== undefined) b = props.yMax;
    const pad = (b - a) * 0.06 || 1;
    return [props.yMin !== undefined ? a : a - pad, props.yMax !== undefined ? b : b + pad];
  }, [series, zero, props.yMin, props.yMax]);

  const ticks = niceTicks(lo, hi, 4, props.yWhole);
  const x = (i: number): number => padL + (n > 1 ? (i / (n - 1)) * pw : pw / 2);
  const y = (v: number): number => padT + ph - ((v - lo) / (hi - lo)) * ph;

  const path = (s: Series): string => {
    let d = '';
    let pen = false;
    for (let i = 0; i < s.values.length; i++) {
      const v = val(s, i);
      if (v === null) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };

  const lastIdx = (s: Series): number => {
    for (let i = s.values.length - 1; i >= 0; i--) if (val(s, i) !== null) return i;
    return -1;
  };

  // 끝 이름표가 겹치지 않게 세로로 벌린다
  const ends = series
    .filter((s) => s.end)
    .map((s) => {
      const i = lastIdx(s);
      return { s, i, yy: i >= 0 ? y(val(s, i)!) : 0 };
    })
    .filter((e) => e.i >= 0)
    .sort((a, b) => a.yy - b.yy);
  for (let k = 1; k < ends.length; k++) if (ends[k]!.yy - ends[k - 1]!.yy < 13) ends[k]!.yy = ends[k - 1]!.yy + 13;

  const onMove = (e: React.MouseEvent<SVGRectElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top + padT;
    const i = Math.max(0, Math.min(n - 1, Math.round((px / Math.max(1, pw)) * (n - 1))));
    // 가장 가까운 선
    let key: string | null = null;
    let best = 18;
    for (const s of series) {
      const v = val(s, i);
      if (v === null) continue;
      const d = Math.abs(y(v) - py);
      if (d < best) {
        best = d;
        key = s.key;
      }
    }
    setHover({ i, key });
    const main = series.filter((s) => !s.muted || s.key === key).filter((s) => val(s, i) !== null);
    show(
      e,
      <>
        <div className="th">{xFmt(i)}</div>
        {main.map((s) => (
          <div className="tr" key={s.key} style={s.key === key ? { fontWeight: 700 } : undefined}>
            <span>
              <i className="tsw" style={{ background: s.color }} />
              {s.name}
              {s.note ? ` · ${s.note}` : ''}
            </span>
            <span>{yFmt(val(s, i)!)}</span>
          </div>
        ))}
      </>,
    );
  };

  return (
    <div className="chart" ref={ref} style={{ height: H }}>
      {size.w > 0 && (
        <svg width={W} height={H} role="img" aria-label={ariaLabel}>
          {bands.map((b, k) => (
            <rect key={k} x={x(b.x0)} y={padT} width={Math.max(0, x(b.x1) - x(b.x0))} height={ph} fill="#16181d" opacity={0.045} />
          ))}
          {ticks.map((t) => (
            <g key={t}>
              <line className={zero && t === 0 ? 'zero' : 'gridline'} x1={padL} x2={padL + pw} y1={y(t)} y2={y(t)} />
              <text x={padL - 6} y={y(t) + 3} textAnchor="end">
                {yFmt(t)}
              </text>
            </g>
          ))}
          {xTicks.map((i) => (
            <text key={i} x={x(i)} y={H - 5} textAnchor="middle">
              {(props.xTickFmt ?? xFmt)(i)}
            </text>
          ))}
          {marks
            .filter((m) => m.y === undefined)
            .map((m, k) => (
              <g key={`v${k}`}>
                <line x1={x(m.x)} x2={x(m.x)} y1={padT - 4} y2={padT + ph} stroke={m.color ?? C.ink3} strokeWidth={1} strokeDasharray="2 3" />
                <text className="lab" x={x(m.x) > padL + pw - 80 ? x(m.x) - 4 : x(m.x) + 4} y={11} textAnchor={x(m.x) > padL + pw - 80 ? 'end' : 'start'} style={{ fill: m.color ?? C.ink3 }}>
                  {m.label}
                </text>
              </g>
            ))}
          {series
            .filter((s) => s.muted)
            .map((s) => (
              <path key={s.key} d={path(s)} fill="none" stroke={s.color} strokeWidth={hover?.key === s.key ? 2 : 1} opacity={hover?.key === s.key ? 1 : 0.55} strokeLinejoin="round" />
            ))}
          {series
            .filter((s) => !s.muted)
            .map((s) => (
              <path key={s.key} d={path(s)} fill="none" stroke={s.color} strokeWidth={s.width ?? 2} strokeDasharray={s.dash ? '5 4' : undefined} strokeLinejoin="round" strokeLinecap="round" />
            ))}
          {marks
            .filter((m) => m.y !== undefined)
            .map((m, k) => (
              <g key={`p${k}`}>
                <circle cx={x(m.x)} cy={y(m.y!)} r={4.5} fill={m.color ?? C.ink} stroke={C.sheet} strokeWidth={2} />
                <text className="lab" x={x(m.x) + 7} y={y(m.y!) - 7} style={{ fill: m.color ?? C.ink, fontWeight: 600 }}>
                  {m.label}
                </text>
              </g>
            ))}
          {ends.map(({ s, i, yy }) => (
            <g key={`e${s.key}`}>
              <circle cx={x(i)} cy={y(val(s, i)!)} r={3.5} fill={s.color} stroke={C.sheet} strokeWidth={2} />
              <text className="end" x={Math.min(x(i) + 8, W - padR + 8)} y={yy + 4}>
                {s.name}
              </text>
            </g>
          ))}
          {hover && (
            <g pointerEvents="none">
              <line x1={x(hover.i)} x2={x(hover.i)} y1={padT} y2={padT + ph} stroke={C.ink} strokeWidth={1} opacity={0.5} />
              {series
                .filter((s) => (!s.muted || s.key === hover.key) && val(s, hover.i) !== null)
                .map((s) => (
                  <circle key={s.key} cx={x(hover.i)} cy={y(val(s, hover.i)!)} r={4} fill={s.color} stroke={C.sheet} strokeWidth={2} />
                ))}
            </g>
          )}
          <rect
            x={padL}
            y={padT}
            width={Math.max(0, pw)}
            height={Math.max(0, ph)}
            fill="transparent"
            style={{ cursor: onPick ? 'pointer' : 'crosshair' }}
            onMouseMove={onMove}
            onMouseLeave={() => {
              setHover(null);
              hide();
            }}
            onClick={() => {
              if (onPick && hover?.key) onPick(hover.key);
            }}
          />
        </svg>
      )}
      {tip}
    </div>
  );
}

export function Legend({ items }: { items: Array<{ name: string; color: string; dash?: boolean; box?: boolean }> }) {
  return (
    <div className="legend">
      {items.map((it) => (
        <span className="li" key={it.name}>
          {it.box ? <i className="bx" style={{ background: it.color }} /> : <i className={`ln${it.dash ? ' dash' : ''}`} style={{ borderTopColor: it.color }} />}
          {it.name}
        </span>
      ))}
    </div>
  );
}

// ───────────────────────── 아령 차트 (원안 → 제안안) ─────────────────────────

export interface DumbRow {
  key: string;
  label: string;
  sub?: string;
  a: number; // 원안 0..1
  b: number; // 제안안 0..1
}

export function Dumbbell(props: { rows: DumbRow[]; rowH?: number; fmt: (v: number) => string; current?: string; onPick?: (key: string) => void; ariaLabel: string; labelW?: number }) {
  const { rows, fmt, current, onPick, ariaLabel } = props;
  const rowH = props.rowH ?? 17;
  const [ref, size] = useSize<HTMLDivElement>();
  const { tip, show, hide } = useTip();
  const [hot, setHot] = useState<string | null>(null);
  const labelW = props.labelW ?? 78;
  const valW = 76;
  const W = Math.max(160, size.w);
  const top = 14;
  const H = top + rows.length * rowH + 4;
  const x0 = labelW;
  const pw = W - labelW - valW;
  const x = (v: number): number => x0 + Math.max(0, Math.min(1, v)) * pw;
  return (
    <div className="chart" ref={ref} style={{ height: H }}>
      {size.w > 0 && (
        <svg width={W} height={H} role="img" aria-label={ariaLabel}>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <g key={t}>
              <line className="gridline" x1={x(t)} x2={x(t)} y1={top - 2} y2={H - 2} />
              <text x={x(t)} y={9} textAnchor="middle">
                {fmt(t)}
              </text>
            </g>
          ))}
          {rows.map((r, k) => {
            const cy = top + k * rowH + rowH / 2;
            const on = hot === r.key || current === r.key;
            return (
              <g
                key={r.key}
                onMouseMove={(e) => {
                  setHot(r.key);
                  show(
                    e,
                    <>
                      <div className="th">{r.sub ?? r.label}</div>
                      <div className="tr">
                        <span>
                          <i className="tsw" style={{ background: C.before }} />
                          원안
                        </span>
                        <span>{fmt(r.a)}</span>
                      </div>
                      <div className="tr">
                        <span>
                          <i className="tsw" style={{ background: C.after }} />
                          제안안
                        </span>
                        <span>{fmt(r.b)}</span>
                      </div>
                    </>,
                  );
                }}
                onMouseLeave={() => {
                  setHot(null);
                  hide();
                }}
                onClick={() => onPick?.(r.key)}
                style={{ cursor: onPick ? 'pointer' : 'default' }}
              >
                <rect x={0} y={cy - rowH / 2} width={W} height={rowH} fill={on ? '#e4effc' : 'transparent'} />
                <text className="lab" x={labelW - 8} y={cy + 3.5} textAnchor="end" style={current === r.key ? { fontWeight: 700, fill: C.ink } : undefined}>
                  {r.label}
                </text>
                <line x1={x(Math.min(r.a, r.b))} x2={x(Math.max(r.a, r.b))} y1={cy} y2={cy} stroke={r.b >= r.a ? C.after : C.crit} strokeWidth={2} opacity={0.45} />
                <circle cx={x(r.a)} cy={cy} r={4} fill={C.before} stroke={C.sheet} strokeWidth={1.5} />
                <circle cx={x(r.b)} cy={cy} r={4.5} fill={C.after} stroke={C.sheet} strokeWidth={1.5} />
                <text x={W - 2} y={cy + 3.5} textAnchor="end">
                  {fmt(r.a)} → <tspan style={{ fill: C.ink, fontWeight: 700 }}>{fmt(r.b)}</tspan>
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {tip}
    </div>
  );
}

// ───────────────────────── 쌓은 가로 막대 ─────────────────────────

export interface Seg {
  key: string;
  name: string;
  value: number;
  color: string;
}

export function StackBar(props: { segs: Seg[]; total?: number; marker?: { value: number; label: string }; fmt: (v: number) => string; height?: number; ariaLabel: string }) {
  const { segs, marker, fmt, ariaLabel } = props;
  const [ref, size] = useSize<HTMLDivElement>();
  const { tip, show, hide } = useTip();
  const sum = segs.reduce((a, s) => a + Math.max(0, s.value), 0);
  const max = Math.max(props.total ?? 0, sum, marker?.value ?? 0) || 1;
  const W = Math.max(120, size.w);
  const barH = props.height ?? 26;
  const top = marker ? 16 : 2;
  const H = top + barH + 4;
  let acc = 0;
  return (
    <div className="chart" ref={ref} style={{ height: H }}>
      {size.w > 0 && (
        <svg width={W} height={H} role="img" aria-label={ariaLabel}>
          <rect x={0} y={top} width={W} height={barH} fill="#f0ede6" />
          {segs.map((s) => {
            const w = (Math.max(0, s.value) / max) * W;
            const x0 = (acc / max) * W;
            acc += Math.max(0, s.value);
            if (w <= 0) return null;
            return (
              <rect
                key={s.key}
                x={x0 + 1}
                y={top}
                width={Math.max(0.5, w - 2)}
                height={barH}
                fill={s.color}
                onMouseMove={(e) =>
                  show(
                    e,
                    <>
                      <div className="tr">
                        <span>
                          <i className="tsw" style={{ background: s.color }} />
                          {s.name}
                        </span>
                        <span>{fmt(s.value)}</span>
                      </div>
                      <div className="th">전체의 {((100 * s.value) / (sum || 1)).toFixed(0)}%</div>
                    </>,
                  )
                }
                onMouseLeave={hide}
              />
            );
          })}
          {marker && (
            <g>
              <line x1={(marker.value / max) * W} x2={(marker.value / max) * W} y1={top - 4} y2={top + barH + 4} stroke={C.ink} strokeWidth={1.5} />
              <text className="lab" x={Math.min(W - 2, (marker.value / max) * W + 5)} y={10} textAnchor={(marker.value / max) * W > W - 90 ? 'end' : 'start'} style={{ fontWeight: 600, fill: C.ink }}>
                {marker.label}
              </text>
            </g>
          )}
        </svg>
      )}
      {tip}
    </div>
  );
}

/** 막대 아래에 붙는 범례 겸 값 목록 */
export function SegList({ segs, fmt, extra }: { segs: Seg[]; fmt: (v: number) => string; extra?: ReactNode }) {
  return (
    <dl className="kv" style={{ gridTemplateColumns: 'auto 1fr', marginTop: 8 }}>
      {segs.map((s) => (
        <FragmentRow key={s.key} k={<><i className="sw" style={{ background: s.color }} />{s.name}</>} v={fmt(s.value)} />
      ))}
      {extra}
    </dl>
  );
}

export function FragmentRow({ k, v, strong }: { k: ReactNode; v: ReactNode; strong?: boolean }) {
  return (
    <>
      <dt style={strong ? { color: C.ink, fontWeight: 650 } : undefined}>{k}</dt>
      <dd style={strong ? { fontWeight: 700 } : undefined}>{v}</dd>
    </>
  );
}
