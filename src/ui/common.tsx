// 여러 탭이 같이 쓰는 작은 부품과 표기 규칙.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BIZ, TIER_NAMES } from '../engine';
import type { BizParams, Ops } from '../engine';

export const STATUS_NAME = ['폐업', '위태', '생존'] as const;

export function StatusTag({ s, month }: { s: number; month?: number }) {
  const k = s === 2 ? 2 : s === 1 ? 1 : 0;
  return (
    <span className={`st s${k}`}>
      {STATUS_NAME[k]}
      {k === 0 && month ? ` · ${month}개월째` : ''}
    </span>
  );
}

const ARCH_LETTER = ['A', 'B', 'C', 'D', 'E'];

/** 설계안 번호 0..499 → 도면 번호 "B-42" (유형 문자 + 좌석 밀도 순번) */
export const designCode = (f: number): string => `${ARCH_LETTER[Math.floor(f / 100) % 5]}-${String((f % 100) + 1).padStart(2, '0')}`;

export function hoursText(bp: BizParams, tier: number): string {
  const [o, c] = bp.hoursOpt[tier] ?? bp.hoursOpt[0]!;
  const two = (h: number): string => String(h % 24).padStart(2, '0');
  return `${two(o)}–${c >= 24 ? (c === 24 ? '24' : `익일 ${two(c)}`) : two(c)}시`;
}

export function opsChips(ops: Ops, bp: BizParams): Array<{ k: string; v: string }> {
  return [
    { k: '피크 인력', v: `${ops.staff}명` },
    { k: '가격', v: TIER_NAMES.price[ops.price] },
    { k: '재료', v: TIER_NAMES.ingredient[ops.ingredient] },
    { k: '인테리어', v: TIER_NAMES.interior[ops.interior] },
    { k: '영업', v: hoursText(bp, ops.hours) },
    ...(bp.deliveryBase > 0 ? [{ k: '배달', v: ops.delivery ? '병행' : '안 함' }] : []),
  ];
}

export const unitName = (biz: keyof typeof BIZ): string => (BIZ[biz].flow === 'browse' ? '진열' : '좌석');

/** 같은 항목이 여러 번 나오면 한 줄로 묶어 횟수를 센다 */
export function tally<T extends string>(list: readonly T[]): Array<{ id: T; n: number }> {
  const out: Array<{ id: T; n: number }> = [];
  for (const id of list) {
    const hit = out.find((o) => o.id === id);
    if (hit) hit.n += 1;
    else out.push({ id, n: 1 });
  }
  return out;
}

/** 받침 유무에 맞춰 조사를 붙인다: josa('카페', '으로', '로') → '카페로' */
export function josa(word: string, withFinal: string, noFinal: string): string {
  const ch = word.charCodeAt(word.length - 1);
  if (ch < 0xac00 || ch > 0xd7a3) return word + noFinal;
  const jong = (ch - 0xac00) % 28;
  // '로/으로'는 ㄹ 받침 뒤에서도 '로'
  if (withFinal === '으로' && jong === 8) return word + noFinal;
  return word + (jong === 0 ? noFinal : withFinal);
}

// ───────────────────────── 툴팁 ─────────────────────────

export interface TipState {
  x: number;
  y: number;
  node: ReactNode;
}

/** 마우스를 따라다니는 툴팁. 화면 밖으로 나가지 않게 위치를 고친다. */
export function useTip(): { tip: ReactNode; show: (e: { clientX: number; clientY: number }, node: ReactNode) => void; hide: () => void } {
  const [st, setSt] = useState<TipState | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    if (!st || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    let left = st.x + 14;
    let top = st.y + 14;
    if (left + r.width > window.innerWidth - 8) left = st.x - r.width - 12;
    if (top + r.height > window.innerHeight - 8) top = st.y - r.height - 12;
    setPos({ left: Math.max(4, left), top: Math.max(4, top) });
  }, [st]);

  const show = useCallback((e: { clientX: number; clientY: number }, node: ReactNode) => setSt({ x: e.clientX, y: e.clientY, node }), []);
  const hide = useCallback(() => setSt(null), []);
  const tip = st ? (
    <div className="tip" ref={ref} style={{ left: pos.left, top: pos.top }} role="tooltip">
      {st.node}
    </div>
  ) : null;
  return { tip, show, hide };
}

// ───────────────────────── 크기 추적 ─────────────────────────

export function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // 첫 그림 전에 한 번 재 둔다 — 그러지 않으면 차트가 한두 프레임 빈 채로 보인다
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const w = r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
    const h = r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth);
    if (w > 0 && h >= 0) setSize({ w, h });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setSize((p) => (Math.abs(p.w - r.width) < 0.5 && Math.abs(p.h - r.height) < 0.5 ? p : { w: r.width, h: r.height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

// ───────────────────────── 숫자 입력 ─────────────────────────

/** 타이핑 중에는 글자를 그대로 두고, 포커스를 떠나거나 Enter를 칠 때 값을 확정한다 */
export function NumField(props: { value: number; min: number; max: number; step: number; onCommit: (v: number) => void; label: string; width?: number }) {
  const { value, min, max, step, onCommit, label, width } = props;
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (raw: string): void => {
    const n = Number(raw.replace(/[, ]/g, ''));
    if (!Number.isFinite(n) || raw.trim() === '') {
      setText(String(value));
      return;
    }
    const v = Math.min(max, Math.max(min, Math.round(n / step) * step));
    setText(String(v));
    if (v !== value) onCommit(v);
  };
  const bump = (dir: number): void => commit(String(value + dir * step));
  return (
    <>
      <button type="button" className="step" onClick={() => bump(-1)} aria-label={`${label} 줄이기`} disabled={value <= min}>
        −
      </button>
      <input
        className="inp numeric"
        style={width ? { width } : undefined}
        inputMode="numeric"
        aria-label={label}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            bump(1);
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            bump(-1);
          }
        }}
      />
      <button type="button" className="step" onClick={() => bump(1)} aria-label={`${label} 늘리기`} disabled={value >= max}>
        +
      </button>
    </>
  );
}

/** 표 보기 전환(차트마다 같은 숫자를 표로도 볼 수 있게) */
export function useTableToggle(): [boolean, ReactNode] {
  const [on, setOn] = useState(false);
  return [
    on,
    <button type="button" className="table-toggle" onClick={() => setOn((v) => !v)} key="tt">
      {on ? '차트로 보기' : '표로 보기'}
    </button>,
  ];
}
