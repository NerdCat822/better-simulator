// 숫자 표기. 금액의 기본 단위는 만원이다.

const MINUS = '−';

const group = (n: number): string => Math.round(n).toLocaleString('ko-KR');

/** 만원 → "1.2억" / "3,400만" */
export function won(v: number, opts: { sign?: boolean; unit?: boolean } = {}): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const s = v < 0 ? MINUS : opts.sign && v > 0 ? '+' : '';
  const unit = opts.unit === false ? '' : '원';
  if (a >= 9995) {
    const eok = a / 10000;
    return `${s}${eok >= 100 ? group(eok) : eok.toFixed(eok >= 10 ? 1 : 2).replace(/\.?0+$/, '')}억${unit}`;
  }
  if (a < 0.5) return `0${unit}`;
  return `${s}${group(a)}만${unit}`;
}

/** 만원 → "+1.2억" (단위 '원' 없이 짧게) */
export const wonShort = (v: number, sign = false): string => won(v, { sign, unit: false });

export function pct(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}

export function int(v: number): string {
  if (!Number.isFinite(v)) return '—';
  return group(v);
}

export function num(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return '—';
  return v.toFixed(digits);
}

/** 분당 인원: 1명 아래로 내려가면 소수 둘째 자리까지 (와인바처럼 천천히 도는 업종) */
export function perMin(v: number): string {
  if (!Number.isFinite(v)) return '—';
  return v.toFixed(v < 0.95 ? 2 : 1);
}

/** 초 → "45초" / "2분 10초" */
export function secs(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const s = Math.max(0, Math.round(v));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r === 0 ? `${m}분` : `${m}분 ${r}초`;
}

/** 시뮬레이션 시계 mm:ss */
export function clock(v: number): string {
  const s = Math.max(0, Math.floor(v));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const meters = (v: number, digits = 1): string => (Number.isFinite(v) ? `${v.toFixed(digits)}m` : '—');

export const pad = (n: number, w: number): string => String(n).padStart(w, '0');

/** 0시~24시+ 시각 표기 */
export const hourLabel = (h: number): string => `${String(h % 24).padStart(2, '0')}시`;

export function signed(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v).toFixed(digits);
  return v < 0 ? `${MINUS}${a}` : v > 0 ? `+${a}` : a;
}
