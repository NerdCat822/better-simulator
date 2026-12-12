// 배치 → 보행 격자 → 주문·픽업·퇴장 동선, 대기 슬롯, 통로 폭.
// 사람이 설 수 있는 칸은 "0.6m × 0.6m가 통째로 비어 있는 곳"으로 본다(격자 0.3m, 2×2).

import { FIX, type BizParams } from './catalog';
import { CELL, EMPTY_PATH, dist, distToPath, footprint, makePath, pointAt, ptRectDist, spanWidth, toWorld } from './geom';
import type { Layout, Nav, NavDisplay, NavIssue, NavTable, OrderPoint, Path, Pt, Rect } from './types';

interface Grid {
  nx: number;
  nz: number;
  free: Uint8Array;
  walk: Uint8Array;
  edge: Uint8Array; // 벽·집기에 붙은 칸
}

const SQ2 = Math.SQRT2;
const DI = [1, -1, 0, 0, 1, 1, -1, -1];
const DJ = [0, 0, 1, -1, 1, -1, 1, -1];
const cc = (i: number): number => (i + 0.5) * CELL;

class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size(): number {
    return this.k.length;
  }
  push(key: number, val: number): void {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p]! <= key) break;
      k[i] = k[p]!;
      v[i] = v[p]!;
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const k = this.k;
    const v = this.v;
    const top = v[0]!;
    const lk = k.pop()!;
    const lv = v.pop()!;
    const n = k.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1]! < k[c]!) c += 1;
        if (k[c]! >= lk) break;
        k[i] = k[c]!;
        v[i] = v[c]!;
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
  peekKey(): number {
    return this.k[0]!;
  }
}

function ptOf(g: Grid, c: number): Pt {
  return { x: cc(c % g.nx), z: cc((c / g.nx) | 0) };
}

function cellAt(g: Grid, x: number, z: number): number {
  const i = Math.floor(x / CELL);
  const j = Math.floor(z / CELL);
  if (i < 0 || j < 0 || i >= g.nx || j >= g.nz) return -1;
  return j * g.nx + i;
}

function step(g: Grid, c: number, k: number): number {
  const i = c % g.nx;
  const j = (c / g.nx) | 0;
  const ni = i + DI[k]!;
  const nj = j + DJ[k]!;
  if (ni < 0 || nj < 0 || ni >= g.nx || nj >= g.nz) return -1;
  const n = nj * g.nx + ni;
  if (!g.walk[n]) return -1;
  if (k >= 4 && (!g.walk[j * g.nx + ni] || !g.walk[nj * g.nx + i])) return -1;
  return n;
}

function buildGrid(layout: Layout, rects: Rect[]): Grid {
  const { W, D } = layout.plate;
  const nx = Math.max(2, Math.round(W / CELL));
  const nz = Math.max(2, Math.round(D / CELL));
  const free = new Uint8Array(nx * nz).fill(1);
  for (const r of rects) {
    const i0 = Math.max(0, Math.ceil(r.x0 / CELL - 0.5 - 1e-6));
    const i1 = Math.min(nx - 1, Math.ceil(r.x1 / CELL - 0.5 - 1e-6) - 1);
    const j0 = Math.max(0, Math.ceil(r.z0 / CELL - 0.5 - 1e-6));
    const j1 = Math.min(nz - 1, Math.ceil(r.z1 / CELL - 0.5 - 1e-6) - 1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) free[j * nx + i] = 0;
  }
  const blk = (a: number, b: number): boolean =>
    a >= 0 && b >= 0 && a + 1 < nx && b + 1 < nz && free[b * nx + a] === 1 && free[b * nx + a + 1] === 1 && free[(b + 1) * nx + a] === 1 && free[(b + 1) * nx + a + 1] === 1;
  const walk = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      if (free[j * nx + i] && (blk(i - 1, j - 1) || blk(i, j - 1) || blk(i - 1, j) || blk(i, j))) walk[j * nx + i] = 1;
    }
  }
  const edge = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i;
      if (!walk[c]) continue;
      if (i === 0 || j === 0 || i === nx - 1 || j === nz - 1 || !free[c - 1] || !free[c + 1] || !free[c - nx] || !free[c + nx]) edge[c] = 1;
    }
  }
  return { nx, nz, free, walk, edge };
}

function snapCell(g: Grid, p: Pt, maxR: number, mask?: Uint8Array): number {
  const r = Math.ceil(maxR / CELL);
  const ci = Math.floor(p.x / CELL);
  const cj = Math.floor(p.z / CELL);
  let best = -1;
  let bd = maxR + 1e-6;
  for (let j = cj - r; j <= cj + r; j++) {
    if (j < 0 || j >= g.nz) continue;
    for (let i = ci - r; i <= ci + r; i++) {
      if (i < 0 || i >= g.nx) continue;
      const idx = j * g.nx + i;
      if (!g.walk[idx] || (mask && !mask[idx])) continue;
      const d = Math.hypot(cc(i) - p.x, cc(j) - p.z);
      if (d < bd) {
        bd = d;
        best = idx;
      }
    }
  }
  return best;
}

function flood(g: Grid, src: number): Uint8Array {
  const seen = new Uint8Array(g.nx * g.nz);
  if (src < 0) return seen;
  const q = new Int32Array(g.nx * g.nz);
  let head = 0;
  let tail = 0;
  q[tail++] = src;
  seen[src] = 1;
  while (head < tail) {
    const c = q[head++]!;
    for (let k = 0; k < 8; k++) {
      const n = step(g, c, k);
      if (n >= 0 && !seen[n]) {
        seen[n] = 1;
        q[tail++] = n;
      }
    }
  }
  return seen;
}

function astar(g: Grid, a: number, b: number): number[] | null {
  if (a < 0 || b < 0) return null;
  if (a === b) return [a];
  const n = g.nx * g.nz;
  const gs = new Float32Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const heap = new MinHeap();
  const bi = b % g.nx;
  const bj = (b / g.nx) | 0;
  const h = (c: number): number => {
    const dx = Math.abs((c % g.nx) - bi);
    const dz = Math.abs(((c / g.nx) | 0) - bj);
    return CELL * (Math.max(dx, dz) + (SQ2 - 1) * Math.min(dx, dz));
  };
  gs[a] = 0;
  heap.push(h(a), a);
  let found = false;
  while (heap.size > 0) {
    const c = heap.pop();
    if (c === b) {
      found = true;
      break;
    }
    if (closed[c]) continue;
    closed[c] = 1;
    for (let k = 0; k < 8; k++) {
      const nb = step(g, c, k);
      if (nb < 0 || closed[nb]) continue;
      const ng = gs[c]! + (k < 4 ? CELL : CELL * SQ2) * (g.edge[nb] ? 1.06 : 1);
      if (ng < gs[nb]! - 1e-7) {
        gs[nb] = ng;
        came[nb] = c;
        heap.push(ng + h(nb), nb);
      }
    }
  }
  if (!found) return null;
  const out: number[] = [];
  for (let c = b; c !== -1; c = came[c]!) {
    out.push(c);
    if (c === a) break;
  }
  out.reverse();
  return out[0] === a ? out : null;
}

function los(g: Grid, p: Pt, q: Pt): boolean {
  const d = dist(p, q);
  if (d < 1e-6) return true;
  const n = Math.ceil(d / 0.15);
  const ux = (q.x - p.x) / d;
  const uz = (q.z - p.z) / d;
  const px = -uz * 0.2;
  const pz = ux * 0.2;
  for (let k = 0; k <= n; k++) {
    const t = (k / n) * d;
    const x = p.x + ux * t;
    const z = p.z + uz * t;
    const c = cellAt(g, x, z);
    if (c < 0 || !g.walk[c]) return false;
    const c1 = cellAt(g, x + px, z + pz);
    const c2 = cellAt(g, x - px, z - pz);
    if (c1 < 0 || c2 < 0 || !g.free[c1] || !g.free[c2]) return false;
  }
  return true;
}

function smooth(g: Grid, cells: number[]): Pt[] {
  const pts = cells.map((c) => ptOf(g, c));
  if (pts.length <= 2) return pts;
  const out: Pt[] = [pts[0]!];
  let i = 0;
  while (i < pts.length - 1) {
    let j = Math.min(pts.length - 1, i + 24);
    while (j > i + 1 && !los(g, pts[i]!, pts[j]!)) j -= 1;
    out.push(pts[j]!);
    i = j;
  }
  return out;
}

function pathBetween(g: Grid, a: number, b: number): Path | null {
  const cells = astar(g, a, b);
  if (!cells) return null;
  return makePath(smooth(g, cells));
}

/** src에서 보행 거리 maxD 안의 칸을 가까운 순으로 */
function vicinity(g: Grid, src: number, maxD: number): Array<{ c: number; d: number }> {
  const out: Array<{ c: number; d: number }> = [];
  if (src < 0) return out;
  const best = new Map<number, number>();
  const done = new Set<number>();
  const heap = new MinHeap();
  best.set(src, 0);
  heap.push(0, src);
  while (heap.size > 0) {
    const d = heap.peekKey();
    const c = heap.pop();
    if (done.has(c)) continue;
    if (d > maxD) break;
    done.add(c);
    out.push({ c, d });
    for (let k = 0; k < 8; k++) {
      const nb = step(g, c, k);
      if (nb < 0 || done.has(nb)) continue;
      const nd = d + (k < 4 ? CELL : CELL * SQ2);
      const cur = best.get(nb);
      if (cur === undefined || nd < cur - 1e-7) {
        best.set(nb, nd);
        heap.push(nd, nb);
      }
    }
  }
  return out;
}

function spaced(g: Grid, cells: Array<{ c: number; d: number }>, minGap: number, skip: (p: Pt, d: number) => boolean, limit: number): Pt[] {
  const out: Pt[] = [];
  for (const { c, d } of cells) {
    const p = ptOf(g, c);
    if (skip(p, d)) continue;
    let ok = true;
    for (const o of out) {
      if (dist(o, p) < minGap) {
        ok = false;
        break;
      }
    }
    if (ok) {
      out.push(p);
      if (out.length >= limit) break;
    }
  }
  return out;
}

const NAV_GRIDS = new WeakMap<Nav, Grid>();

/** 임의 두 점 사이 경로(캐시). 막혀 있으면 직선으로 대신한다. */
export function route(nav: Nav, a: Pt, b: Pt): Path {
  const g = NAV_GRIDS.get(nav);
  if (!g) return makePath([a, b]);
  const ca = snapCell(g, a, 0.9);
  const cb = snapCell(g, b, 0.9);
  if (ca < 0 || cb < 0) return makePath([a, b]);
  const key = ca * g.nx * g.nz + cb;
  const hit = nav.routeCache.get(key);
  if (hit) return hit;
  const p = pathBetween(g, ca, cb) ?? makePath([ptOf(g, ca), ptOf(g, cb)]);
  nav.routeCache.set(key, p);
  return p;
}

export function buildNav(layout: Layout, bp: BizParams): Nav {
  const { W, D, doors } = layout.plate;
  const rects = layout.fixtures.map((f) => footprint(f));
  const g = buildGrid(layout, rects);
  const issues: NavIssue[] = [];

  const inDoor = doors.find((d) => d.role !== 'out') ?? doors[0]!;
  const outDoor = doors.find((d) => d.role === 'out') ?? inDoor;
  const sameDoor = inDoor === outDoor;
  const entCell = snapCell(g, { x: inDoor.x, z: D - 0.15 }, 0.95);
  const reach = flood(g, entCell);
  if (entCell < 0) issues.push({ code: 'door', msg: '입구 바로 안쪽이 막혀 있어요.' });
  let exitCell = sameDoor ? entCell : snapCell(g, { x: outDoor.x, z: D - 0.15 }, 0.95, reach);
  if (exitCell < 0) exitCell = entCell;
  const entrance = entCell >= 0 ? ptOf(g, entCell) : { x: inDoor.x, z: D - 0.15 };
  const exit = exitCell >= 0 ? ptOf(g, exitCell) : entrance;

  // ── 주문 지점
  const order: OrderPoint[] = [];
  const orderCells: number[] = [];
  const staffSpots: Pt[] = [];
  let pickFixture: (typeof layout.fixtures)[number] | null = null;
  for (const f of layout.fixtures) {
    const s = FIX[f.kind];
    if (f.kind === 'pos' || f.kind === 'kiosk') {
      const c = snapCell(g, toWorld(f, 0, s.d / 2 + 0.3), 0.5, reach);
      if (c >= 0) {
        order.push({ pt: ptOf(g, c), kind: f.kind, fixtureId: f.id });
        orderCells.push(c);
      }
      if (f.kind === 'pos') staffSpots.push(toWorld(f, 0, -0.3));
    } else if (f.kind === 'pickup') {
      if (!pickFixture) pickFixture = f;
      staffSpots.push(toWorld(f, 0, -0.3));
    } else if (f.kind === 'kitchen') {
      staffSpots.push(toWorld(f, 0, 0));
    }
  }
  // POS를 앞에 두어 0번이 주 주문대가 되게 한다
  const firstPos = order.findIndex((o) => o.kind === 'pos');
  if (firstPos > 0) {
    const [o] = order.splice(firstPos, 1);
    const [c] = orderCells.splice(firstPos, 1);
    order.unshift(o!);
    orderCells.unshift(c!);
  }
  const needsOrder = bp.flow !== 'table';
  if (needsOrder && order.length === 0) issues.push({ code: 'order', msg: '주문대 앞에 설 자리가 없거나 주문대가 없어요.' });

  // ── 주 동선
  let toOrder: Path = EMPTY_PATH;
  let toPickup: Path | null = null;
  let toExit: Path = EMPTY_PATH;
  const mainOrderCell = orderCells[0] ?? -1;
  if (mainOrderCell >= 0 && entCell >= 0) {
    const p = pathBetween(g, entCell, mainOrderCell);
    if (p) toOrder = p;
    else issues.push({ code: 'route', msg: '입구에서 주문대까지 길이 막혀 있어요.' });
  }

  let pickCell = -1;
  const wantsPickup = bp.flow === 'counter' && bp.flowP.makeShare > 0;
  if (wantsPickup) {
    if (pickFixture) {
      pickCell = snapCell(g, toWorld(pickFixture, 0, FIX.pickup.d / 2 + 0.3), 0.5, reach);
      if (pickCell < 0) issues.push({ code: 'pickup', msg: '픽업대 앞이 막혀 있어요.' });
    }
    if (pickCell < 0) pickCell = mainOrderCell; // 픽업대가 없으면 주문대에서 받는다
  }
  if (pickCell >= 0 && mainOrderCell >= 0) {
    toPickup = pickCell === mainOrderCell ? makePath([ptOf(g, pickCell)]) : pathBetween(g, mainOrderCell, pickCell);
  }
  const leaveCell = pickCell >= 0 ? pickCell : mainOrderCell >= 0 ? mainOrderCell : entCell;
  if (leaveCell >= 0 && exitCell >= 0) {
    const p = pathBetween(g, leaveCell, exitCell);
    if (p) toExit = p;
  }

  // ── 주문 줄 슬롯: 주문대에서 입구 쪽으로 0.6m 간격
  const slots: Pt[] = [];
  if (toOrder.len > 0) {
    for (let k = 0; k < 16; k++) {
      const s = toOrder.len - (0.75 + 0.6 * k);
      if (s < 0.3) break;
      slots.push(pointAt(toOrder, s));
    }
  }
  const queue = { slots, capIn: slots.length, path: toOrder };

  // ── 픽업 대기존
  let pickup: Nav['pickup'] = null;
  if (pickCell >= 0) {
    const pt = ptOf(g, pickCell);
    const near = vicinity(g, pickCell, 2.1);
    const all = spaced(g, near, 0.55, (_p, d) => d < 0.45, 14);
    const zone: Pt[] = [];
    const overflow: Pt[] = [];
    for (const p of all) {
      const onFlow = distToPath(p, toOrder) < 0.42 || distToPath(p, toExit) < 0.42;
      if (onFlow) overflow.push(p);
      else zone.push(p);
    }
    for (const f of layout.fixtures) {
      if (f.kind !== 'bench') continue;
      if (Math.hypot(f.x - pt.x, f.z - pt.z) > 4.2) continue;
      for (const sp of FIX.bench.seatPts) zone.push(toWorld(f, sp.x, sp.z));
    }
    pickup = { pt, fixtureId: pickFixture?.id ?? order[0]?.fixtureId ?? '', zone, overflow, cap: Math.max(1, zone.length) };
  }

  // ── 진열대
  const displays: NavDisplay[] = [];
  for (const f of layout.fixtures) {
    const s = FIX[f.kind];
    if (s.browsePts.length === 0) continue;
    const seen = new Set<number>();
    const dslots: Pt[] = [];
    for (const b of s.browsePts) {
      const c = snapCell(g, toWorld(f, b.x, b.z), 0.32, reach);
      if (c >= 0 && !seen.has(c)) {
        seen.add(c);
        dslots.push(ptOf(g, c));
      }
    }
    if (dslots.length > 0) displays.push({ fixtureId: f.id, slots: dslots });
  }

  // ── 좌석
  const tables: NavTable[] = [];
  let seats = 0;
  let seatsEff = 0;
  for (const f of layout.fixtures) {
    const s = FIX[f.kind];
    if (s.seats === 0) continue;
    const r = footprint(f);
    let acc = -1;
    let bd = Infinity;
    const i0 = Math.floor((r.x0 - 0.35) / CELL);
    const i1 = Math.floor((r.x1 + 0.35) / CELL);
    const j0 = Math.floor((r.z0 - 0.35) / CELL);
    const j1 = Math.floor((r.z1 + 0.35) / CELL);
    for (let j = j0; j <= j1; j++) {
      if (j < 0 || j >= g.nz) continue;
      for (let i = i0; i <= i1; i++) {
        if (i < 0 || i >= g.nx) continue;
        const c = j * g.nx + i;
        if (!reach[c]) continue;
        const d = Math.hypot(cc(i) - f.x, cc(j) - f.z);
        if (d < bd) {
          bd = d;
          acc = c;
        }
      }
    }
    const reachable = acc >= 0;
    tables.push({
      fixtureId: f.id,
      kind: f.kind,
      cap: s.seats,
      seats: s.seatPts.map((p) => toWorld(f, p.x, p.z)),
      access: reachable ? ptOf(g, acc) : { x: f.x, z: f.z },
      reachable,
    });
    if (reachable) {
      seats += s.seats;
      seatsEff += s.seats * s.seatEff;
    }
  }
  if (bp.flow === 'table' && seats === 0) issues.push({ code: 'route', msg: '손님이 앉을 수 있는 좌석이 없어요.' });

  // ── 입구 대기 자리(좌석 대기)
  const waitSlots: Pt[] = [];
  if (entCell >= 0 && bp.flow === 'table') {
    const near = vicinity(g, entCell, 2.4);
    for (const p of spaced(g, near, 0.6, (p) => Math.abs(p.x - inDoor.x) < 0.5 && p.z > D - 1.3, 5)) waitSlots.push(p);
    for (const f of layout.fixtures) {
      if (f.kind !== 'bench') continue;
      if (Math.hypot(f.x - entrance.x, f.z - entrance.z) > 4.5) continue;
      for (const sp of FIX.bench.seatPts) waitSlots.push(toWorld(f, sp.x, sp.z));
    }
  }

  // ── 동선 충돌
  const exitSlots: number[] = [];
  const pickSlots: number[] = [];
  const queueInZone: number[] = [];
  for (let k = 0; k < slots.length; k++) {
    const sp = slots[k]!;
    const wHere = spanWidth(W, D, rects, sp);
    if (toExit.len > 0 && wHere < 1.5 && distToPath(sp, toExit) < 0.45) exitSlots.push(k);
    if (k >= 1 && toPickup && toPickup.len > 0 && wHere < 1.5 && distToPath(sp, toPickup) < 0.45) pickSlots.push(k);
    if (pickup) {
      for (const zp of pickup.zone) {
        if (dist(zp, sp) < 0.5) {
          queueInZone.push(k);
          break;
        }
      }
    }
  }
  const entryThroughPick = pickup !== null && toOrder.len > 0 && distToPath(pickup.pt, toOrder) < 0.95 && pickCell !== mainOrderCell;

  // ── 통로 폭
  const widthAlong = (p: Path | null, from = 0, to = Infinity): number => {
    if (!p || p.len <= 0) return Infinity;
    let m = Infinity;
    const end = Math.min(p.len, to);
    for (let s = Math.max(0, from); s <= end + 1e-6; s += 0.3) {
      const w = spanWidth(W, D, rects, pointAt(p, s));
      if (w < m) m = w;
    }
    return m;
  };
  const aisleQueue = widthAlong(toOrder);
  const aislePickup = Math.min(widthAlong(toPickup, (toPickup?.len ?? 0) - 1.2), widthAlong(toExit, 0, 1.2));
  let aisleMin = Math.min(aisleQueue, widthAlong(toPickup), widthAlong(toExit));
  if (!Number.isFinite(aisleMin)) aisleMin = Math.min(W, D);

  let entryGap = Math.min(D, 6);
  for (const r of rects) {
    if (r.x1 > inDoor.x - 0.45 && r.x0 < inDoor.x + 0.45) entryGap = Math.min(entryGap, Math.max(0, D - r.z1));
  }

  let walkCells = 0;
  let freeCells = 0;
  for (let i = 0; i < reach.length; i++) {
    if (reach[i]) walkCells += 1;
    if (g.free[i]) freeCells += 1;
  }

  const ok = issues.length === 0 && entCell >= 0 && (bp.flow === 'table' || (toOrder.len > 0 && toExit.len > 0));
  if (!ok && issues.length === 0) issues.push({ code: 'route', msg: '동선이 이어지지 않아요.' });

  const fin = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
  const nav: Nav = {
    ok,
    issues,
    nx: g.nx,
    nz: g.nz,
    free: g.free,
    walk: reach,
    plate: layout.plate,
    rects,
    entrance,
    exit,
    sameDoor,
    order,
    queue,
    pickup,
    displays,
    tables,
    waitSlots,
    staffSpots,
    paths: { toOrder, toPickup, toExit },
    conflicts: { exitSlots, pickSlots, queueInZone, entryThroughPick },
    m: {
      walkOrder: toOrder.len,
      walkPickup: toPickup?.len ?? 0,
      walkExit: toExit.len,
      walkTotal: toOrder.len + (toPickup?.len ?? 0) + toExit.len,
      aisleMin: fin(aisleMin, Math.min(W, D)),
      aisleQueue: fin(aisleQueue, Math.min(W, D)),
      aislePickup: fin(aislePickup, Math.min(W, D)),
      entryGap,
      doorCap: Math.max(1, Math.floor(inDoor.w / 0.75)),
      queueCap: slots.length,
      pickupCap: pickup ? pickup.cap : 0,
      seats,
      seatsEff,
      tables: tables.filter((t) => t.reachable).length,
      standCap: Math.max(2, Math.floor((walkCells * CELL * CELL) / 0.9)),
      freeArea: freeCells * CELL * CELL,
      walkCells,
      crossExit: exitSlots.length * 0.6,
      crossPick: pickSlots.length * 0.6,
      browseSlots: displays.reduce((a, d) => a + d.slots.length, 0),
      waitCap: waitSlots.length,
    },
    routeCache: new Map(),
  };
  NAV_GRIDS.set(nav, g);
  return nav;
}

/** 주 동선에서 가장 좁은 지점 — 3D 화면의 치수 표기에 쓴다 */
export function narrowestPoint(nav: Nav): { pt: Pt; width: number } | null {
  const { W, D } = nav.plate;
  let best: { pt: Pt; width: number } | null = null;
  for (const p of [nav.paths.toOrder, nav.paths.toPickup, nav.paths.toExit]) {
    if (!p || p.len <= 0) continue;
    for (let s = 0.6; s <= p.len - 0.6; s += 0.3) {
      const pt = pointAt(p, s);
      const w = spanWidth(W, D, nav.rects, pt);
      if (!best || w < best.width) best = { pt, width: w };
    }
  }
  return best;
}

/** 집기와 주 동선 사이 최소 거리 — 동선을 가장 침범하는 테이블을 고를 때 쓴다 */
export function intrusion(nav: Nav, r: Rect): number {
  let m = Infinity;
  for (const p of [nav.paths.toOrder, nav.paths.toPickup, nav.paths.toExit]) {
    if (!p || p.len <= 0) continue;
    for (let s = 0; s <= p.len + 1e-6; s += 0.3) {
      const d = ptRectDist(pointAt(p, s), r);
      if (d < m) m = d;
    }
  }
  if (nav.pickup) m = Math.min(m, ptRectDist(nav.pickup.pt, r) - 0.6);
  return m;
}
