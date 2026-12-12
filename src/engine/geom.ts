// 평면 기하 유틸. 모든 집기는 0.3m 모듈 위에 놓이고, 보행 격자도 같은 모듈을 쓴다.

import { FIX } from './catalog';
import type { Fixture, Layout, Path, Pt, Rect, Rot } from './types';

export const CELL = 0.3;
const EPS = 1e-6;

export function dims(f: Pick<Fixture, 'kind' | 'rot'>): [number, number] {
  const s = FIX[f.kind];
  return f.rot === 90 || f.rot === 270 ? [s.d, s.w] : [s.w, s.d];
}

export function footprint(f: Pick<Fixture, 'kind' | 'rot' | 'x' | 'z'>): Rect {
  const [w, d] = dims(f);
  return { x0: f.x - w / 2, z0: f.z - d / 2, x1: f.x + w / 2, z1: f.z + d / 2 };
}

/** 정면 방향 단위벡터 (x, z) */
export function frontVec(rot: Rot): [number, number] {
  switch (rot) {
    case 0:
      return [0, 1];
    case 90:
      return [1, 0];
    case 180:
      return [0, -1];
    default:
      return [-1, 0];
  }
}

/** 집기 로컬 좌표(정면 = +lz) → 월드 좌표 */
export function toWorld(f: Pick<Fixture, 'x' | 'z' | 'rot'>, lx: number, lz: number): Pt {
  switch (f.rot) {
    case 0:
      return { x: f.x + lx, z: f.z + lz };
    case 90:
      return { x: f.x + lz, z: f.z - lx };
    case 180:
      return { x: f.x - lx, z: f.z - lz };
    default:
      return { x: f.x - lz, z: f.z + lx };
  }
}

export function overlap(a: Rect, b: Rect, gap = 0): boolean {
  return a.x0 < b.x1 + gap - EPS && a.x1 > b.x0 - gap + EPS && a.z0 < b.z1 + gap - EPS && a.z1 > b.z0 - gap + EPS;
}

export function rectDist(a: Rect, b: Rect): number {
  const dx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
  const dz = Math.max(0, a.z0 - b.z1, b.z0 - a.z1);
  return Math.hypot(dx, dz);
}

export function ptRectDist(p: Pt, r: Rect): number {
  const dx = Math.max(0, r.x0 - p.x, p.x - r.x1);
  const dz = Math.max(0, r.z0 - p.z, p.z - r.z1);
  return Math.hypot(dx, dz);
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function snapTo(v: number, step: number): number {
  return Math.round(v / step) * step;
}

/** 문 앞에 비워 둬야 하는 영역 */
export function doorZones(layout: Layout, depth = 0.6): Rect[] {
  const { D, doors } = layout.plate;
  return doors.map((d) => ({ x0: d.x - d.w / 2, x1: d.x + d.w / 2, z0: D - depth, z1: D }));
}

/** 집기를 그 자리에 둘 수 있는가 — 바닥 안쪽, 다른 집기·문과 겹치지 않음 */
export function canPlace(layout: Layout, f: Fixture, ignoreId?: string): boolean {
  const r = footprint(f);
  const { W, D } = layout.plate;
  if (r.x0 < -EPS || r.z0 < -EPS || r.x1 > W + EPS || r.z1 > D + EPS) return false;
  for (const o of layout.fixtures) {
    if (o.id === ignoreId || o.id === f.id) continue;
    if (overlap(r, footprint(o))) return false;
  }
  for (const dz of doorZones(layout)) if (overlap(r, dz)) return false;
  return true;
}

export function makePath(pts: Pt[]): Path {
  const cum: number[] = [0];
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += dist(pts[i - 1]!, pts[i]!);
    cum.push(len);
  }
  return { pts, cum, len };
}

export const EMPTY_PATH: Path = { pts: [], cum: [0], len: 0 };

/** 경로 위 누적 거리 s 지점 */
export function pointAt(path: Path, s: number): Pt {
  const n = path.pts.length;
  if (n === 0) return { x: 0, z: 0 };
  if (s <= 0 || n === 1) return path.pts[0]!;
  if (s >= path.len) return path.pts[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (path.cum[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const a = path.pts[lo]!;
  const b = path.pts[hi]!;
  const seg = path.cum[hi]! - path.cum[lo]!;
  const t = seg > 0 ? (s - path.cum[lo]!) / seg : 0;
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

/** 경로의 [s0, s1] 구간 */
export function subPath(path: Path, s0: number, s1: number): Path {
  const a = Math.max(0, Math.min(path.len, s0));
  const b = Math.max(a, Math.min(path.len, s1));
  const pts: Pt[] = [pointAt(path, a)];
  for (let i = 0; i < path.pts.length; i++) {
    const c = path.cum[i]!;
    if (c > a + EPS && c < b - EPS) pts.push(path.pts[i]!);
  }
  pts.push(pointAt(path, b));
  return makePath(pts);
}

export function reversePath(path: Path): Path {
  return makePath([...path.pts].reverse());
}

export function joinPaths(...paths: Path[]): Path {
  const pts: Pt[] = [];
  for (const p of paths) {
    for (const q of p.pts) {
      const last = pts[pts.length - 1];
      if (!last || dist(last, q) > 1e-4) pts.push(q);
    }
  }
  return makePath(pts);
}

function ptSegDist(p: Pt, a: Pt, b: Pt): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  if (l2 === 0) return dist(p, a);
  let t = ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t));
}

export function distToPath(p: Pt, path: Path): number {
  const n = path.pts.length;
  if (n === 0) return Infinity;
  if (n === 1) return dist(p, path.pts[0]!);
  let best = Infinity;
  for (let i = 1; i < n; i++) {
    const d = ptSegDist(p, path.pts[i - 1]!, path.pts[i]!);
    if (d < best) best = d;
  }
  return best;
}

/** 한 점에서 좌우·앞뒤로 막히기 전까지의 폭 중 좁은 쪽 = 그 지점의 통로 폭 */
export function spanWidth(W: number, D: number, rects: Rect[], p: Pt): number {
  const body = 0.25;
  let left = 0;
  let right = W;
  let down = 0;
  let up = D;
  for (const r of rects) {
    if (p.z > r.z0 - body && p.z < r.z1 + body) {
      if (r.x1 <= p.x + EPS) left = Math.max(left, r.x1);
      else if (r.x0 >= p.x - EPS) right = Math.min(right, r.x0);
    }
    if (p.x > r.x0 - body && p.x < r.x1 + body) {
      if (r.z1 <= p.z + EPS) down = Math.max(down, r.z1);
      else if (r.z0 >= p.z - EPS) up = Math.min(up, r.z0);
    }
  }
  return Math.max(0, Math.min(right - left, up - down));
}

/** 배치 안에서 겹치지 않는 id. 전역 상태 없이 정해져 워커·메인 결과가 같다. */
export function nextId(kind: string, taken: Set<string>): string {
  let n = 1;
  while (taken.has(`${kind}-${n}`)) n += 1;
  return `${kind}-${n}`;
}
