// 유전자 → 평면 배치 생성, 그리고 설계자 에이전트가 쓰는 배치 수정 연산.

import { BIZ, FIX, PY, type BizParams } from './catalog';
import { CELL, canPlace, dims, dist, distToPath, footprint, frontVec, nextId, overlap, pointAt, ptRectDist, rectDist, snapTo } from './geom';
import { buildNav, intrusion } from './nav';
import { clamp, halton, hash32, lerp } from './rng';
import type { BizType, Fixture, FixtureKind, Genes, Layout, Nav, Plate, Pt, Rect, Rot, Tier } from './types';

const r2 = (v: number): number => Math.round(v * 100) / 100;

export function plateFor(areaPy: number, aspect: number): { W: number; D: number } {
  const area = areaPy * PY;
  const W = Math.max(4.5, snapTo(Math.sqrt(area * aspect), CELL));
  const D = Math.max(3.3, snapTo(area / W, CELL));
  return { W: r2(W), D: r2(D) };
}

function makePlate(areaPy: number, aspect: number, g: Genes): Plate {
  const { W, D } = plateFor(areaPy, aspect);
  const xs = [1.2, r2(snapTo(W / 2, CELL)), r2(W - 1.2)];
  if (g.twoDoors) {
    return { W, D, doors: [{ x: xs[0]!, w: 0.9, role: 'in' }, { x: xs[2]!, w: 0.9, role: 'out' }] };
  }
  return { W, D, doors: [{ x: xs[g.door]!, w: 0.9, role: 'both' }] };
}

// ───────────────────────── 빌더 ─────────────────────────

class Builder {
  fixtures: Fixture[] = [];
  private taken = new Set<string>();
  constructor(public plate: Plate, from?: Fixture[]) {
    if (from) {
      this.fixtures = from.map((f) => ({ ...f }));
      for (const f of from) this.taken.add(f.id);
    }
  }
  get layout(): Layout {
    return { plate: this.plate, fixtures: this.fixtures };
  }
  mk(kind: FixtureKind, x: number, z: number, rot: Rot): Fixture {
    const [w, d] = dims({ kind, rot });
    const x0 = clamp(snapTo(x - w / 2, CELL), 0, this.plate.W - w);
    const z0 = clamp(snapTo(z - d / 2, CELL), 0, this.plate.D - d);
    return { id: '', kind, x: r2(x0 + w / 2), z: r2(z0 + d / 2), rot };
  }
  commit(f: Fixture): Fixture {
    f.id = nextId(f.kind, this.taken);
    this.taken.add(f.id);
    this.fixtures.push(f);
    return f;
  }
  add(kind: FixtureKind, x: number, z: number, rot: Rot = 0): Fixture | null {
    const f = this.mk(kind, x, z, rot);
    if (!canPlace(this.layout, f)) return null;
    return this.commit(f);
  }
  first(kind: FixtureKind, cands: Array<[number, number, Rot]>): Fixture | null {
    for (const [x, z, rot] of cands) {
      const f = this.add(kind, x, z, rot);
      if (f) return f;
    }
    return null;
  }
}

function frontPt(f: Fixture, off = 0.45): Pt {
  const [fx, fz] = frontVec(f.rot);
  const [w, d] = dims(f);
  const half = fx !== 0 ? w / 2 : d / 2;
  return { x: f.x + fx * (half + off), z: f.z + fz * (half + off) };
}

function frontZone(f: Fixture, width: number, depth: number): Rect {
  const [fx, fz] = frontVec(f.rot);
  const [w, d] = dims(f);
  const half = fx !== 0 ? w / 2 : d / 2;
  const cx = f.x + fx * (half + depth / 2);
  const cz = f.z + fz * (half + depth / 2);
  const hw = fx !== 0 ? depth / 2 : width / 2;
  const hd = fx !== 0 ? width / 2 : depth / 2;
  return { x0: cx - hw, x1: cx + hw, z0: cz - hd, z1: cz + hd };
}

function segRect(p: Pt, q: Pt, w: number): Rect {
  return { x0: Math.min(p.x, q.x) - w / 2, x1: Math.max(p.x, q.x) + w / 2, z0: Math.min(p.z, q.z) - w / 2, z1: Math.max(p.z, q.z) + w / 2 };
}

/** ㄱ자 통로 */
function legRects(a: Pt, b: Pt, w: number, vertFirst: boolean): { rects: Rect[]; line: Pt[] } {
  const corner = vertFirst ? { x: a.x, z: b.z } : { x: b.x, z: a.z };
  return { rects: [segRect(a, corner, w), segRect(corner, b, w)], line: [a, corner, b] };
}

function ptLineDist(p: Pt, line: Pt[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const l2 = vx * vx + vz * vz;
    let t = l2 > 0 ? ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2 : 0;
    t = clamp(t, 0, 1);
    best = Math.min(best, Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t)));
  }
  return best;
}

// ───────────────────────── 패킹 ─────────────────────────

interface PackOpts {
  kinds: FixtureKind[];
  pref: Partial<Record<FixtureKind, number>>;
  target: number;
  unit: (k: FixtureKind) => number;
  gap: number;
  keep: Rect[];
  spines: Pt[][];
  jitter: number;
  reserved?: (r: Rect) => boolean;
  centerLine?: boolean; // 중앙선 정렬(런웨이형)
  maxCount?: number;
}

const WALL_ONLY: Partial<Record<FixtureKind, true>> = { barseat: true, shelf: true, bench: true };

function pack(b: Builder, o: PackOpts): number {
  const { W, D } = b.plate;
  const eps = 1e-6;
  type Cand = { kind: FixtureKind; x: number; z: number; rot: Rot; r: Rect; score: number };
  const cands: Cand[] = [];
  const existing = b.fixtures.map((f) => ({ r: footprint(f), soft: FIX[f.kind].role === 'seating' || FIX[f.kind].role === 'display' }));
  const doorKeep: Rect[] = b.plate.doors.map((d) => ({ x0: d.x - d.w / 2 - 0.15, x1: d.x + d.w / 2 + 0.15, z0: D - 0.9, z1: D }));

  for (const kind of o.kinds) {
    const wallOnly = WALL_ONLY[kind] === true;
    const rots: Rot[] = wallOnly ? [0, 90, 180, 270] : [0, 90];
    for (const rot of rots) {
      const [w, d] = dims({ kind, rot });
      const nxs = Math.round((W - w) / CELL);
      const nzs = Math.round((D - d) / CELL);
      for (let iz = 0; iz <= nzs; iz++) {
        for (let ix = 0; ix <= nxs; ix++) {
          const x0 = ix * CELL;
          const z0 = iz * CELL;
          const tl = x0 < eps;
          const tr = x0 + w > W - eps;
          const tb = z0 < eps;
          const tf = z0 + d > D - eps;
          const touches = (tl ? 1 : 0) + (tr ? 1 : 0) + (tb ? 1 : 0) + (tf ? 1 : 0);
          if (wallOnly) {
            // 정면이 안쪽을 보도록 등 뒤가 벽에 붙어야 한다
            if ((rot === 0 && !tb) || (rot === 180 && !tf) || (rot === 90 && !tl) || (rot === 270 && !tr)) continue;
          } else if (touches === 0 && (ix % 2 !== 0 || iz % 2 !== 0)) {
            continue; // 안쪽 후보는 0.6m 간격으로만
          }
          const r: Rect = { x0, z0, x1: x0 + w, z1: z0 + d };
          let bad = false;
          for (const k of o.keep) {
            if (overlap(r, k)) {
              bad = true;
              break;
            }
          }
          if (bad) continue;
          for (const k of doorKeep) {
            if (overlap(r, k)) {
              bad = true;
              break;
            }
          }
          if (bad) continue;
          for (const e of existing) {
            if (overlap(r, e.r, e.soft ? o.gap : 0.3)) {
              bad = true;
              break;
            }
          }
          if (bad) continue;
          if (o.reserved && o.reserved(r)) continue;

          const c: Pt = { x: x0 + w / 2, z: z0 + d / 2 };
          let score = o.pref[kind] ?? 0;
          const island = kind === 'display';
          if (island) score += touches > 0 ? -0.9 : 0.2;
          else score += touches >= 2 ? 2.6 : touches === 1 ? 2.0 : 0;
          if (kind === 'table2' || kind === 'table4') {
            const along = (rot === 90 && (tb || tf)) || (rot === 0 && (tl || tr));
            if (along) score += kind === 'table2' ? 0.5 : 0.3;
          }
          if (tf && !island) score += 0.4; // 창가
          let sd = 3;
          for (const line of o.spines) sd = Math.min(sd, ptLineDist(c, line));
          score += (island ? 0.15 : 0.45) * sd;
          score += 0.08 * o.unit(kind);
          if (o.centerLine) score -= 0.5 * Math.abs(c.z - D / 2);
          score += (hash32(o.jitter, kind, ix, iz, rot) / 4294967296) * 0.25;
          cands.push({ kind, x: c.x, z: c.z, rot, r, score });
        }
      }
    }
  }
  cands.sort((a, b2) => b2.score - a.score || a.x - b2.x || a.z - b2.z);

  let units = 0;
  let count = 0;
  const placed: Rect[] = [];
  for (const c of cands) {
    if (units >= o.target) break;
    if (o.maxCount !== undefined && count >= o.maxCount) break;
    const u = o.unit(c.kind);
    if (units + u > o.target + Math.max(1, u / 2)) continue; // 목표를 크게 넘기지 않는다
    let bad = false;
    for (const p of placed) {
      if (overlap(c.r, p, o.gap)) {
        bad = true;
        break;
      }
    }
    if (bad) continue;
    b.commit({ id: '', kind: c.kind, x: r2(c.x), z: r2(c.z), rot: c.rot });
    placed.push(c.r);
    units += u;
    count += 1;
  }
  return units;
}

const gapFor = (crowd: number, wide = false): number => {
  const steps = wide ? [1.2, 0.9, 0.6] : [0.9, 0.6, 0.3];
  return crowd < 0.34 ? steps[0]! : crowd < 0.67 ? steps[1]! : steps[2]!;
};

// ───────────────────────── 업종별 배치 ─────────────────────────

interface Svc {
  pos: Fixture | null;
  pick: Fixture | null;
  keep: Rect[];
  spines: Pt[][];
}

function inDoorX(plate: Plate): number {
  return (plate.doors.find((d) => d.role !== 'out') ?? plate.doors[0]!).x;
}
function outDoorX(plate: Plate): number {
  return (plate.doors.find((d) => d.role === 'out') ?? plate.doors.find((d) => d.role !== 'out') ?? plate.doors[0]!).x;
}

/** 문 → 주문 → 픽업 → 출구로 이어지는 통로와 서비스 앞 공간을 비워 둔다 */
function serviceKeep(b: Builder, pos: Fixture | null, pick: Fixture | null, crowd: number): { keep: Rect[]; spines: Pt[][] } {
  const { D } = b.plate;
  const keep: Rect[] = [];
  const spines: Pt[][] = [];
  const sw = lerp(1.5, 0.6, crowd);
  const dIn: Pt = { x: inDoorX(b.plate), z: D };
  const dOut: Pt = { x: outDoorX(b.plate), z: D };
  for (const d of b.plate.doors) keep.push({ x0: d.x - 0.9, x1: d.x + 0.9, z0: D - lerp(1.8, 0.9, crowd), z1: D });
  let last: Pt = dIn;
  if (pos) {
    keep.push(frontZone(pos, FIX.pos.w, lerp(2.4, 0.9, crowd)));
    const pf = frontPt(pos, lerp(0.75, 0.45, crowd));
    const leg = legRects(dIn, pf, sw, true);
    keep.push(...leg.rects);
    spines.push(leg.line);
    last = pf;
  }
  if (pick) {
    keep.push(frontZone(pick, FIX.pickup.w, lerp(1.5, 0.6, crowd)));
    const kf = frontPt(pick, lerp(0.75, 0.45, crowd));
    const leg = legRects(last, kf, sw, false);
    keep.push(...leg.rects);
    spines.push(leg.line);
    last = kf;
  }
  if (pos || pick) {
    const leg = legRects(last, dOut, sw, false);
    keep.push(...leg.rects);
    spines.push(leg.line);
  }
  return { keep, spines };
}

function placeCounter(b: Builder, g: Genes, bakery: boolean): Svc {
  const { W, D } = b.plate;
  const doorX = inDoorX(b.plate);
  let arch = g.arch;
  if (arch === 2 && D < 5.1) arch = 0;
  if (arch === 4 && D < 4.5) arch = 0;
  let pos: Fixture | null = null;
  let pick: Fixture | null = null;

  if (arch === 1) {
    pos = b.add('pos', Math.max(2.1, W * 0.3), 0.75, 0);
    const px = pos ? pos.x : W * 0.3;
    pick = b.first('pickup', [[Math.min(W - 0.75, Math.max(px + 2.85, W * 0.72)), 0.75, 0], [px + 1.65, 0.75, 0]]);
  } else if (arch === 2) {
    const zc = clamp(D * 0.42, 2.25, D - 2.85);
    pos = b.add('pos', W * 0.5 - 0.9, zc, 0);
    const px = pos ? pos.x : W * 0.5;
    pick = b.first('pickup', [[px + 1.65 + (g.split ? 1.5 : 0), zc, 0], [px + 1.65, zc, 0], [px - 1.65, zc, 0]]);
  } else if (arch === 3) {
    pick = g.split && D >= 4.8 ? b.add('pickup', W - 0.75, 2.55, 270) : b.add('pickup', W - 0.75, 0.75, 0);
    pos = b.first('pos', [[W - 2.4, 0.75, 0], [W - 4.2, 0.75, 0]]);
  } else if (arch === 4) {
    pick = b.add('pickup', 0.75, g.split ? Math.min(D - 2.1, 4.05) : 2.25, 90);
    pos = b.first('pos', [[2.4, 0.75, 0], [4.2, 0.75, 0]]);
  } else {
    const posX = clamp([W * 0.25, W * 0.5, W * 0.75][g.cpos]!, 0.9, W - 0.9);
    pos = b.add('pos', posX, 0.75, 0);
    const px = pos ? pos.x : posX;
    const toDoor = doorX >= px ? 1 : -1;
    const dir = g.pickNear ? toDoor : -toDoor;
    const off = 1.65 + (g.split ? 2.4 : 0);
    pick = b.first('pickup', [[px + dir * off, 0.75, 0], [px - dir * off, 0.75, 0], [px + dir * 1.65, 0.75, 0], [px - dir * 1.65, 0.75, 0]]);
  }
  if (!pos) pos = b.first('pos', [[W / 2, 0.75, 0], [0.9, 0.75, 0], [W - 0.9, 0.75, 0]]);

  if (bakery && W >= 8.4) {
    const px = pos ? pos.x : W / 2;
    const right: [number, number, Rot] = [W - 1.5, 1.05, 0];
    const left: [number, number, Rot] = [1.5, 1.05, 0];
    b.first('kitchen', px < W / 2 ? [right, left] : [left, right]);
  }

  // 진열대
  const wantDisplay = bakery ? 1 : g.display;
  if (wantDisplay === 1 || (bakery && g.display !== 2)) {
    const gapM = snapTo(lerp(0.9, 2.7, g.gap), CELL);
    const zc = D - gapM - 0.45;
    b.first('display', [[doorX, zc, 0], [doorX + 0.9, zc, 0], [doorX - 0.9, zc, 0], [doorX, zc - 0.6, 0]]);
  } else if (wantDisplay === 2 || bakery) {
    const zc = clamp(D * 0.55, 2.4, D - 1.5);
    b.first('display', [[0.45, zc, 90], [W - 0.45, zc, 270], [0.45, zc + 0.9, 90], [W - 0.45, zc + 0.9, 270], [W / 2, D - 1.8, 0]]);
  }

  if (g.kiosk && pos) {
    const toDoor = doorX >= pos.x ? 1 : -1;
    b.first('kiosk', [
      [pos.x + toDoor * 1.2, 0.3, 0],
      [pos.x - toDoor * 1.2, 0.3, 0],
      [doorX + 1.35, D - 0.3, 180],
      [doorX - 1.35, D - 0.3, 180],
    ]);
  }
  if (g.bench && pick) {
    const bx = clamp(pick.x, 1.05, W - 1.05);
    b.first('bench', [[bx, D - 0.3, 180], [bx + 2.1, D - 0.3, 180], [bx - 2.1, D - 0.3, 180]]);
  }
  return { pos, pick, ...serviceKeep(b, pos, pick, g.seatDensity) };
}

const COUNTER_SEAT_MULT = [1.0, 0.6, 0.9, 1.25, 1.0];
const COUNTER_PREF: Array<Partial<Record<FixtureKind, number>>> = [
  { table2: 0.3, table4: 0.2, communal: -0.3, barseat: -0.2 },
  { table2: 0.3, barseat: 0.3, table4: -0.4, communal: -1 },
  { table2: 0.3, communal: 0.2, table4: 0, barseat: 0 },
  { table4: 0.5, communal: 0.4, table2: 0.1, barseat: -0.3 },
  { barseat: 0.6, table2: 0.3, table4: 0, communal: -0.3 },
];

function seatKinds(areaPy: number, biz: BizType): FixtureKind[] {
  const k: FixtureKind[] = ['table2', 'table4'];
  if (biz !== 'bakery') k.push('barseat');
  if (areaPy >= 14) k.push('communal');
  return k;
}

function placePopup(b: Builder, g: Genes): Svc {
  const { W, D } = b.plate;
  const doorX = inDoorX(b.plate);
  const spots: Array<Array<[number, number, Rot]>> = [
    [[W / 2, 0.75, 0]],
    [[W - 0.9, 0.75, 0]],
    [[W - 0.75, D / 2, 270], [W - 0.9, 0.75, 0]],
    [[0.9, 0.75, 0]],
    [[W * 0.35, 0.75, 0]],
  ];
  const pos = b.first('pos', [...spots[g.arch]!, [W / 2, 0.75, 0]]);
  if (g.arch === 2 || g.display === 1) {
    const gapM = snapTo(lerp(0.9, 2.7, g.gap), CELL);
    const zc = D - gapM - 0.45;
    b.first('display', [[doorX, zc, 0], [doorX + 0.9, zc, 0], [doorX - 0.9, zc, 0]]);
  }
  if (g.kiosk && pos) b.first('kiosk', [[pos.x + 1.2, 0.3, 0], [pos.x - 1.2, 0.3, 0]]);
  return { pos, pick: null, ...serviceKeep(b, pos, null, g.seatDensity * 0.7) };
}

const POPUP_PREF: Array<Partial<Record<FixtureKind, number>>> = [
  { display: 0.5, shelf: 0.1 },
  { shelf: 0.7, display: 0 },
  { display: 0.3, shelf: 0.3 },
  { display: 0.6, shelf: -0.2 },
  { display: 0.3, shelf: 0.4 },
];

function placeWine(b: Builder, g: Genes): Svc {
  const { W, D } = b.plate;
  const doorX = inDoorX(b.plate);
  const spots: Array<[number, number, Rot]> = [[W / 2, 0.75, 0], [W - 0.9, 0.75, 0], [0.9, 0.75, 0], [W / 2, 0.75, 0], [0.9, 0.75, 0]];
  const pos = b.first('pos', [spots[g.arch]!, [W / 2, 0.75, 0]]);
  const px = pos ? pos.x : W / 2;
  const bars = g.arch === 0 ? 2 + (g.seatDensity > 0.6 ? 1 : 0) : g.arch === 4 ? 2 : g.seatDensity > 0.5 ? 1 : 0;
  const barSpots: Array<[number, number, Rot]> =
    g.arch === 4
      ? [[px + 2.1, 0.45, 0], [0.45, 3.0, 90], [px + 4.5, 0.45, 0]]
      : [[px - 2.1, 0.45, 0], [px + 2.1, 0.45, 0], [px - 4.5, 0.45, 0], [px + 4.5, 0.45, 0]];
  let placedBars = 0;
  for (const s of barSpots) {
    if (placedBars >= bars) break;
    if (b.add('barseat', s[0], s[1], s[2])) placedBars += 1;
  }
  b.first('host', [[doorX + 1.2, D - 1.2, 180], [doorX - 1.2, D - 1.2, 180]]);
  if (g.bench) b.first('bench', [[doorX + 2.4, D - 0.3, 180], [doorX - 2.4, D - 0.3, 180]]);
  const c = g.seatDensity;
  const sw = lerp(1.5, 0.6, c);
  const keep: Rect[] = [];
  const spines: Pt[][] = [];
  for (const d of b.plate.doors) keep.push({ x0: d.x - 0.9, x1: d.x + 0.9, z0: D - lerp(1.8, 0.9, c), z1: D });
  const mid: Pt = { x: doorX, z: D / 2 };
  const a = legRects({ x: doorX, z: D }, mid, sw, true);
  const across = segRect({ x: W * 0.15, z: D / 2 }, { x: W * 0.85, z: D / 2 }, sw);
  keep.push(...a.rects, across);
  spines.push(a.line, [{ x: W * 0.15, z: D / 2 }, { x: W * 0.85, z: D / 2 }]);
  if (pos) keep.push(frontZone(pos, FIX.pos.w, lerp(1.5, 0.9, c)));
  return { pos, pick: null, keep, spines };
}

const WINE_PREF: Array<Partial<Record<FixtureKind, number>>> = [
  { table2: 0.3, table4: 0.1, communal: -0.4, barseat: 0.2 },
  { table2: 0.4, table4: 0.4, communal: -0.2, barseat: -0.4 },
  { communal: 0.9, table2: 0.1, table4: -0.2, barseat: -0.4 },
  { table4: 0.8, table2: 0, communal: -0.3, barseat: -0.4 },
  { barseat: 0.5, table2: 0.3, table4: 0, communal: -0.4 },
];

const seatsOf = (k: FixtureKind): number => FIX[k].seats;

function mirrorLayout(layout: Layout): Layout {
  const W = layout.plate.W;
  const flip = (rot: Rot): Rot => (rot === 90 ? 270 : rot === 270 ? 90 : rot);
  return {
    plate: { ...layout.plate, doors: layout.plate.doors.map((d) => ({ ...d, x: r2(W - d.x) })) },
    fixtures: layout.fixtures.map((f) => ({ ...f, x: r2(W - f.x), rot: flip(f.rot) })),
  };
}

export function countSeats(layout: Layout): number {
  let n = 0;
  for (const f of layout.fixtures) n += FIX[f.kind].seats;
  return n;
}

export function countKind(layout: Layout, kind: FixtureKind): number {
  let n = 0;
  for (const f of layout.fixtures) if (f.kind === kind) n += 1;
  return n;
}

/** 유전자 → 배치. 항상 동선이 이어지는 배치를 돌려준다(안 되면 좌석을 덜어 낸다). */
export function generateLayout(biz: BizType, areaPy: number, aspect: number, g: Genes): Layout {
  const bp = BIZ[biz];
  const plate = makePlate(areaPy, aspect, g);
  const b = new Builder(plate);
  const crowd = g.seatDensity;
  const density = lerp(bp.seatsPerPy[0], bp.seatsPerPy[1], crowd);

  if (bp.flow === 'counter') {
    const svc = placeCounter(b, g, biz === 'bakery');
    const arch = Math.min(g.arch, 4);
    const target = Math.round(areaPy * density * COUNTER_SEAT_MULT[arch]!);
    pack(b, {
      kinds: seatKinds(areaPy, biz), pref: COUNTER_PREF[arch]!, target, unit: seatsOf,
      gap: gapFor(crowd), keep: svc.keep, spines: svc.spines, jitter: g.jitter,
    });
  } else if (bp.flow === 'browse') {
    const svc = placePopup(b, g);
    const have = countKind(b.layout, 'display');
    const target = Math.max(2, Math.round(areaPy * density)) - have;
    pack(b, {
      kinds: ['display', 'shelf'], pref: POPUP_PREF[Math.min(g.arch, 4)]!, target, unit: () => 1,
      gap: gapFor(crowd, true), keep: svc.keep, spines: svc.spines, jitter: g.jitter, centerLine: g.arch === 3,
    });
    if (g.bench) b.first('bench', [[plate.W - 1.05, plate.D - 0.3, 180], [1.05, plate.D - 0.3, 180]]);
  } else {
    const svc = placeWine(b, g);
    const arch = Math.min(g.arch, 4);
    const target = Math.max(4, Math.round(areaPy * density)) - countSeats(b.layout);
    const kinds: FixtureKind[] = ['table2', 'table4', 'barseat'];
    if (areaPy >= 14) kinds.push('communal');
    pack(b, { kinds, pref: WINE_PREF[arch]!, target, unit: seatsOf, gap: gapFor(crowd), keep: svc.keep, spines: svc.spines, jitter: g.jitter });
  }

  let layout = g.mirror ? mirrorLayout(b.layout) : b.layout;
  layout = repair(layout, bp);
  return layout;
}

/** 닿을 수 없는 좌석을 치우고, 동선이 끊겼으면 동선에 가까운 것부터 덜어 낸다 */
function repair(layout: Layout, bp: BizParams): Layout {
  let cur = layout;
  for (let iter = 0; iter < 12; iter++) {
    const nav = buildNav(cur, bp);
    const dead = new Set(nav.tables.filter((t) => !t.reachable).map((t) => t.fixtureId));
    if (nav.ok && dead.size === 0) return cur;
    if (dead.size > 0) {
      cur = { plate: cur.plate, fixtures: cur.fixtures.filter((f) => !dead.has(f.id)) };
      continue;
    }
    // 동선이 막힘: 문·주문대에 가까운 좌석/진열부터 제거
    const soft = cur.fixtures.filter((f) => FIX[f.kind].role === 'seating' || FIX[f.kind].role === 'display' || FIX[f.kind].role === 'decor');
    if (soft.length === 0) return cur;
    const anchor = cur.fixtures.find((f) => f.kind === 'pos');
    const door: Pt = { x: inDoorX(cur.plate), z: cur.plate.D };
    let worst = soft[0]!;
    let wd = Infinity;
    for (const f of soft) {
      const r = footprint(f);
      const d = Math.min(ptRectDist(door, r), anchor ? ptRectDist(frontPt(anchor), r) : Infinity);
      if (d < wd) {
        wd = d;
        worst = f;
      }
    }
    cur = { plate: cur.plate, fixtures: cur.fixtures.filter((f) => f.id !== worst.id) };
  }
  return cur;
}

// ───────────────────────── 유전자 표본 ─────────────────────────

const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53];

/** 설계안 f(0..499)의 유전자. 100개 단위로 배치 유형이, 그 안에서는 좌석 밀도가 낮→높 순으로 늘어선다. */
export function sampleGenes(f: number, seed: number, biz: BizType): Genes {
  const arch = Math.floor(f / 100) % 5;
  const k = f % 100;
  const idx = f + 1;
  const u = (dim: number): number => {
    const rot = hash32(seed, 'gene', dim) / 4294967296;
    return (halton(idx, PRIMES[dim % PRIMES.length]!) + rot) % 1;
  };
  const tier = (v: number): Tier => (v < 1 / 3 ? 0 : v < 2 / 3 ? 1 : 2);
  const staffU = u(8);
  const hoursU = u(12);
  const dispU = u(5);
  const counter = BIZ[biz].flow === 'counter';
  return {
    arch,
    seatDensity: (k + 0.5) / 100,
    door: Math.min(2, Math.floor(u(0) * 3)) as 0 | 1 | 2,
    cpos: Math.min(2, Math.floor(u(1) * 3)) as 0 | 1 | 2,
    twoDoors: u(2) < 0.2,
    split: u(3) < 0.4,
    pickNear: u(4) < 0.5,
    display: dispU < 0.35 ? 1 : dispU < 0.6 ? 2 : 0,
    gap: u(6),
    bench: u(7) < 0.35,
    kiosk: u(13) < 0.3,
    mirror: u(14) < 0.5,
    staff: staffU < 0.25 ? 1 : staffU < 0.7 ? 2 : staffU < 0.94 ? 3 : 4,
    price: tier(u(9)),
    ingredient: tier(u(10)),
    interior: tier(u(11)),
    hours: hoursU < 0.3 ? 0 : hoursU < 0.75 ? 1 : 2,
    delivery: counter && u(15) < 0.3,
    jitter: hash32(seed, 'jit', f),
  };
}

/** 처음 가게를 여는 사람이 흔히 그리는 배치 — 좌석은 빽빽, 주문대는 문 정면 */
export function noviceGenes(): Genes {
  return {
    arch: 0, seatDensity: 0.86, door: 1, cpos: 1, twoDoors: false, split: false, pickNear: true,
    display: 1, gap: 0.12, bench: false, kiosk: false, mirror: false,
    staff: 2, price: 1, ingredient: 1, interior: 1, hours: 1, delivery: false, jitter: 7,
  };
}

// ───────────────────────── 배치 수정 연산 ─────────────────────────

/** 주 동선 주변을 예약해 두는 마스크 */
function reservedMask(nav: Nav, corridor: number): (r: Rect) => boolean {
  const { nx, nz } = nav;
  const mask = new Uint8Array(nx * nz);
  const mark = (p: Pt, rad: number): void => {
    const i0 = Math.max(0, Math.floor((p.x - rad) / CELL));
    const i1 = Math.min(nx - 1, Math.floor((p.x + rad) / CELL));
    const j0 = Math.max(0, Math.floor((p.z - rad) / CELL));
    const j1 = Math.min(nz - 1, Math.floor((p.z + rad) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) mask[j * nx + i] = 1;
  };
  for (const p of [nav.paths.toOrder, nav.paths.toPickup, nav.paths.toExit]) {
    if (!p || p.len <= 0) continue;
    for (let s = 0; s <= p.len + 1e-6; s += 0.3) mark(pointAt(p, s), corridor);
  }
  for (const s of nav.queue.slots) mark(s, 0.6);
  if (nav.pickup) {
    mark(nav.pickup.pt, 0.9);
    for (const z of nav.pickup.zone) mark(z, 0.35);
  }
  mark(nav.entrance, 1.2);
  mark(nav.exit, 1.2);
  for (const d of nav.displays) for (const s of d.slots) mark(s, 0.35);
  for (const o of nav.order) mark(o.pt, 0.6);
  return (r: Rect): boolean => {
    const i0 = Math.max(0, Math.ceil(r.x0 / CELL - 0.5 - 1e-6));
    const i1 = Math.min(nx - 1, Math.ceil(r.x1 / CELL - 0.5 - 1e-6) - 1);
    const j0 = Math.max(0, Math.ceil(r.z0 / CELL - 0.5 - 1e-6));
    const j1 = Math.min(nz - 1, Math.ceil(r.z1 / CELL - 0.5 - 1e-6) - 1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (mask[j * nx + i]) return true;
    return false;
  };
}

const isSeat = (f: Fixture): boolean => FIX[f.kind].seats > 0;
const isUnit = (f: Fixture, bp: BizParams): boolean => (bp.flow === 'browse' ? FIX[f.kind].role === 'display' : isSeat(f));

/** 동선을 가장 침범하는 좌석(진열)부터 n단위만큼 덜어 낸다 */
export function opRemoveUnits(layout: Layout, nav: Nav, bp: BizParams, n: number): Layout | null {
  const units = layout.fixtures.filter((f) => isUnit(f, bp));
  const minKeep = bp.flow === 'browse' ? 2 : 0;
  if (units.length <= minKeep) return null;
  const ranked = units.map((f) => ({ f, d: intrusion(nav, footprint(f)) })).sort((a, b2) => a.d - b2.d || a.f.id.localeCompare(b2.f.id));
  const drop = new Set<string>();
  let removed = 0;
  for (const { f } of ranked) {
    if (removed >= n) break;
    if (units.length - drop.size <= minKeep) break;
    drop.add(f.id);
    removed += bp.flow === 'browse' ? 1 : FIX[f.kind].seats;
  }
  if (drop.size === 0) return null;
  return { plate: layout.plate, fixtures: layout.fixtures.filter((f) => !drop.has(f.id)) };
}

/** 동선을 건드리지 않는 자리에 좌석(진열)을 n단위 더한다 */
export function opAddUnits(layout: Layout, nav: Nav, bp: BizParams, areaPy: number, n: number, jitter: number): Layout | null {
  const b = new Builder(layout.plate, layout.fixtures);
  const browse = bp.flow === 'browse';
  const kinds: FixtureKind[] = browse ? ['display', 'shelf'] : bp.id === 'bakery' ? ['table2', 'table4'] : ['table2', 'table4', 'barseat'];
  void areaPy;
  const added = pack(b, {
    kinds, pref: browse ? { display: 0.2, shelf: 0.3 } : { table2: 0.4, table4: 0.1, barseat: 0.2 },
    target: n, unit: browse ? () => 1 : seatsOf, gap: browse ? 0.6 : 0.3, keep: [], spines: [], jitter,
    reserved: reservedMask(nav, 0.6),
  });
  if (added <= 0) return null;
  return b.layout;
}

/** 픽업대를 주문 줄에서 떨어진 벽으로 옮긴다 */
export function opSplitPickup(layout: Layout, nav: Nav, bp: BizParams): Layout | null {
  const pick = layout.fixtures.find((f) => f.kind === 'pickup');
  const pos = layout.fixtures.find((f) => f.kind === 'pos');
  if (!pick || !pos || !nav.pickup || nav.order.length === 0) return null;
  const { W, D } = layout.plate;
  const posPt = nav.order[0]!.pt;
  const sep = dist(nav.pickup.pt, posPt);
  const clean = nav.conflicts.exitSlots.length + nav.conflicts.pickSlots.length + nav.conflicts.queueInZone.length === 0;
  if (sep >= 2.7 && clean) return null;

  const hard = layout.fixtures.filter((f) => f.id !== pick.id && FIX[f.kind].role !== 'seating' && FIX[f.kind].role !== 'decor' && FIX[f.kind].role !== 'display');
  const soft = layout.fixtures.filter((f) => f.id !== pick.id && !hard.includes(f));
  const doors: Rect[] = layout.plate.doors.map((d) => ({ x0: d.x - 0.9, x1: d.x + 0.9, z0: D - 1.5, z1: D }));
  type Cand = { f: Fixture; score: number; drop: Fixture[] };
  const cands: Cand[] = [];
  const consider = (x: number, z: number, rot: Rot): void => {
    const f: Fixture = { ...pick, x: r2(x), z: r2(z), rot };
    const r = footprint(f);
    if (r.x0 < -1e-6 || r.z0 < -1e-6 || r.x1 > W + 1e-6 || r.z1 > D + 1e-6) return;
    const fz = frontZone(f, FIX.pickup.w, 1.2);
    if (fz.x0 < -1e-6 || fz.z0 < -1e-6 || fz.x1 > W + 1e-6 || fz.z1 > D + 1e-6) return;
    for (const h of hard) {
      const hr = footprint(h);
      if (overlap(r, hr) || overlap(fz, hr)) return;
    }
    for (const dz of doors) if (overlap(r, dz)) return;
    const a = frontPt(f);
    const dPos = dist(a, posPt);
    if (dPos < 2.4 || dPos > 9) return;
    const drop = soft.filter((s) => overlap(r, footprint(s), 0.3) || overlap(fz, footprint(s)));
    let lost = 0;
    for (const s of drop) lost += FIX[s.kind].seats;
    const score = Math.min(3, distToPath(a, nav.paths.toOrder)) - 0.15 * dPos - 0.12 * dist(a, nav.exit) - 0.3 * lost;
    cands.push({ f, score, drop });
  };
  for (let x = 0.75; x <= W - 0.75 + 1e-6; x += 0.6) consider(x, 0.75, 0);
  for (let z = 0.75; z <= D - 2.1 + 1e-6; z += 0.6) {
    consider(0.75, z, 90);
    consider(W - 0.75, z, 270);
  }
  cands.sort((a, b2) => b2.score - a.score || a.f.x - b2.f.x || a.f.z - b2.f.z);
  for (const c of cands.slice(0, 4)) {
    const dropIds = new Set(c.drop.map((d) => d.id));
    const next: Layout = { plate: layout.plate, fixtures: layout.fixtures.filter((f) => !dropIds.has(f.id)).map((f) => (f.id === pick.id ? c.f : f)) };
    const nn = buildNav(next, bp);
    if (nn.ok && nn.pickup && dist(nn.pickup.pt, nn.order[0]?.pt ?? posPt) >= 2.1) return repair(next, bp);
  }
  return null;
}

function wallSpots(layout: Layout, kind: FixtureKind, step = 0.6): Array<[number, number, Rot]> {
  const { W, D } = layout.plate;
  const out: Array<[number, number, Rot]> = [];
  const [w0, d0] = dims({ kind, rot: 0 });
  for (let x = w0 / 2; x <= W - w0 / 2 + 1e-6; x += step) {
    out.push([x, d0 / 2, 0]);
    out.push([x, D - d0 / 2, 180]);
  }
  for (let z = w0 / 2; z <= D - w0 / 2 + 1e-6; z += step) {
    out.push([d0 / 2, z, 90]);
    out.push([W - d0 / 2, z, 270]);
  }
  return out;
}

/** 입구를 막는 진열대를 벽 쪽으로 옮긴다 */
export function opMoveDisplay(layout: Layout, nav: Nav, bp: BizParams): Layout | null {
  const near = layout.fixtures.find((f) => f.kind === 'display' && ptRectDist(nav.entrance, footprint(f)) < 2.1);
  if (!near) return null;
  const rest: Layout = { plate: layout.plate, fixtures: layout.fixtures.filter((f) => f.id !== near.id) };
  const navRest = buildNav(rest, bp);
  const reserved = reservedMask(navRest, 0.75);
  let best: Fixture | null = null;
  let bs = -Infinity;
  for (const [x, z, rot] of wallSpots(rest, 'display')) {
    const f: Fixture = { ...near, x: r2(x), z: r2(z), rot };
    if (!canPlace(rest, f)) continue;
    const r = footprint(f);
    if (reserved(r) || reserved(frontZone(f, FIX.display.w, 0.6))) continue;
    const s = Math.min(4, ptRectDist(nav.entrance, r)) - 0.1 * ptRectDist(nav.order[0]?.pt ?? nav.entrance, r);
    if (s > bs) {
      bs = s;
      best = f;
    }
  }
  if (!best) {
    // 옮길 벽이 없으면: 카페는 치우고, 진열이 필수인 업종은 그대로 둔다
    if (bp.flowP.browseProb >= 1) return null;
    return navRest.ok ? rest : null;
  }
  const next: Layout = { plate: layout.plate, fixtures: [...rest.fixtures, best] };
  return buildNav(next, bp).ok ? next : null;
}

/** 픽업대(또는 입구) 근처 벽에 대기 벤치를 놓는다 */
export function opAddBench(layout: Layout, nav: Nav, bp: BizParams): Layout | null {
  if (countKind(layout, 'bench') >= 2) return null;
  const target = bp.flow === 'table' ? nav.entrance : nav.pickup?.pt;
  if (!target) return null;
  const reserved = reservedMask(nav, 0.6);
  const taken = new Set(layout.fixtures.map((f) => f.id));
  let best: Fixture | null = null;
  let bd = Infinity;
  for (const [x, z, rot] of wallSpots(layout, 'bench')) {
    const f: Fixture = { id: nextId('bench', taken), kind: 'bench', x: r2(x), z: r2(z), rot };
    if (!canPlace(layout, f)) continue;
    const r = footprint(f);
    if (reserved(r)) continue;
    const d = ptRectDist(target, r);
    if (d < bd && d <= 4.0) {
      bd = d;
      best = f;
    }
  }
  if (!best) return null;
  const next: Layout = { plate: layout.plate, fixtures: [...layout.fixtures, best] };
  return buildNav(next, bp).ok ? next : null;
}

/** 주문 줄 옆에 키오스크를 놓는다 */
export function opAddKiosk(layout: Layout, nav: Nav, bp: BizParams): Layout | null {
  if (bp.flow === 'table' || countKind(layout, 'kiosk') >= 1 || nav.order.length === 0) return null;
  const posPt = nav.order[0]!.pt;
  const taken = new Set(layout.fixtures.map((f) => f.id));
  const { W, D } = layout.plate;
  let best: Fixture | null = null;
  let bs = -Infinity;
  const spots = wallSpots(layout, 'kiosk', 0.3);
  // 벽이 멀면 주문 줄 옆 바닥에도 둘 수 있다
  for (let k = 2; k < Math.min(8, nav.queue.slots.length); k++) {
    const s = nav.queue.slots[k]!;
    spots.push([s.x + 0.9, s.z, 270], [s.x - 0.9, s.z, 90], [s.x, s.z - 0.9, 0], [s.x, s.z + 0.9, 180]);
  }
  for (const [x, z, rot] of spots) {
    const f: Fixture = { id: nextId('kiosk', taken), kind: 'kiosk', x: r2(snapTo(x - 0.3, CELL) + 0.3), z: r2(snapTo(z - 0.3, CELL) + 0.3), rot };
    if (!canPlace(layout, f)) continue;
    const a = frontPt(f, 0.3);
    if (a.x < 0.3 || a.z < 0.3 || a.x > W - 0.3 || a.z > D - 0.3) continue;
    const dq = distToPath(a, nav.paths.toOrder);
    const dp = dist(a, posPt);
    if (dp < 1.2 || dp > 5.5) continue;
    if (nav.pickup && dist(a, nav.pickup.pt) < 1.2) continue;
    if (dist(a, nav.entrance) < 1.2) continue;
    if (distToPath({ x: f.x, z: f.z }, nav.paths.toOrder) < 0.5 || distToPath({ x: f.x, z: f.z }, nav.paths.toExit) < 0.5) continue;
    const s = -Math.abs(dq - 0.6) - 0.08 * dp;
    if (s > bs) {
      bs = s;
      best = f;
    }
  }
  if (!best) return null;
  const next: Layout = { plate: layout.plate, fixtures: [...layout.fixtures, best] };
  const nn = buildNav(next, bp);
  return nn.ok && nn.order.some((o) => o.kind === 'kiosk') ? next : null;
}

/** 사용자가 3D에서 집기를 추가할 때 빈자리를 찾아 준다 */
export function findFreeSpot(layout: Layout, kind: FixtureKind): Fixture | null {
  const { W, D } = layout.plate;
  const taken = new Set(layout.fixtures.map((f) => f.id));
  const id = nextId(kind, taken);
  const rots: Rot[] = [0, 90, 180, 270];
  let best: Fixture | null = null;
  let bs = -Infinity;
  for (const rot of rots) {
    const [w, d] = dims({ kind, rot });
    for (let x0 = 0; x0 <= W - w + 1e-6; x0 += CELL) {
      for (let z0 = 0; z0 <= D - d + 1e-6; z0 += CELL) {
        const f: Fixture = { id, kind, x: r2(x0 + w / 2), z: r2(z0 + d / 2), rot };
        if (!canPlace(layout, f)) continue;
        const r = footprint(f);
        let clear = 3;
        for (const o of layout.fixtures) clear = Math.min(clear, rectDist(r, footprint(o)));
        const wall = x0 < 1e-6 || z0 < 1e-6 || x0 + w > W - 1e-6 ? 0.4 : 0;
        const s = clear + wall - (rot !== 0 ? 0.05 : 0);
        if (s > bs) {
          bs = s;
          best = f;
        }
      }
    }
  }
  return best;
}
