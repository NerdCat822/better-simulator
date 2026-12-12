// 집기·사람 모형. 흰 모형(마케트) 위에 잉크 선을 얹는 방식으로 그린다.
// 같은 종류의 집기는 합쳐 둔 지오메트리를 나눠 쓴다.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FIX } from '../engine';
import type { FixtureKind } from '../engine';

export const PALETTE = {
  paper: 0xf1efe9,
  sheet: 0xfbfaf7,
  ink: 0x16181d,
  graphite: 0x343841,
  white: 0xffffff,
  soft: 0xd9d5cb,
  kraft: 0xeadfcb,
  glass: 0xcfe3fb,
  leaf: 0x9fb59a,
  blue: 0x257de0,
  blueInk: 0x1b64be,
  orange: 0xf47230,
  serious: 0xf18a59,
  crit: 0xdc3c3d,
} as const;

type MatKey = 'white' | 'graphite' | 'soft' | 'kraft' | 'glass' | 'leaf' | 'blue';

const mats: Record<MatKey, THREE.Material> = {
  white: new THREE.MeshStandardMaterial({ color: PALETTE.white, roughness: 0.92, metalness: 0 }),
  graphite: new THREE.MeshStandardMaterial({ color: PALETTE.graphite, roughness: 0.85, metalness: 0 }),
  soft: new THREE.MeshStandardMaterial({ color: PALETTE.soft, roughness: 0.95, metalness: 0 }),
  kraft: new THREE.MeshStandardMaterial({ color: PALETTE.kraft, roughness: 0.95, metalness: 0 }),
  glass: new THREE.MeshStandardMaterial({ color: PALETTE.glass, roughness: 0.2, metalness: 0, transparent: true, opacity: 0.38 }),
  leaf: new THREE.MeshStandardMaterial({ color: PALETTE.leaf, roughness: 1, metalness: 0, flatShading: true }),
  blue: new THREE.MeshStandardMaterial({ color: PALETTE.blue, roughness: 0.7, metalness: 0 }),
};

export const edgeMat = new THREE.LineBasicMaterial({ color: PALETTE.ink, transparent: true, opacity: 0.62 });
export const edgeSelMat = new THREE.LineBasicMaterial({ color: PALETTE.blue });
export const edgeBadMat = new THREE.LineBasicMaterial({ color: PALETTE.crit });

interface Part {
  geo: THREE.BufferGeometry;
  mat: MatKey;
  edges: boolean;
}

class Kit {
  parts: Part[] = [];
  box(w: number, h: number, d: number, x: number, y: number, z: number, mat: MatKey, edges = true): this {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y + h / 2, z);
    this.parts.push({ geo: g, mat, edges });
    return this;
  }
  cyl(r: number, h: number, x: number, y: number, z: number, mat: MatKey, seg = 14, edges = true): this {
    const g = new THREE.CylinderGeometry(r, r, h, seg);
    g.translate(x, y + h / 2, z);
    this.parts.push({ geo: g, mat, edges });
    return this;
  }
  blob(r: number, x: number, y: number, z: number, mat: MatKey): this {
    const g = new THREE.IcosahedronGeometry(r, 0);
    g.translate(x, y, z);
    this.parts.push({ geo: g, mat, edges: true });
    return this;
  }
  /** 의자: 앉는 면 + 등받이(바깥쪽) */
  chair(x: number, z: number, back: number): this {
    this.box(0.38, 0.44, 0.38, x, 0, z, 'soft');
    if (back !== 0) this.box(0.38, 0.36, 0.05, x, 0.44, z + back * 0.165, 'soft');
    return this;
  }
}

interface Built {
  meshes: Array<{ geo: THREE.BufferGeometry; mat: MatKey }>;
  edges: THREE.BufferGeometry;
}

const cache = new Map<FixtureKind, Built>();

function design(kind: FixtureKind): Kit {
  const k = new Kit();
  const s = FIX[kind];
  switch (kind) {
    case 'pos':
      // 앞(+z): 손님이 서는 카운터, 뒤: 머신이 놓인 작업대. 직원은 그 사이에 선다.
      k.box(1.8, 0.98, 0.62, 0, 0, 0.44, 'graphite');
      k.box(1.86, 0.045, 0.7, 0, 0.98, 0.44, 'white');
      k.box(0.3, 0.26, 0.24, 0.5, 1.025, 0.44, 'graphite');
      k.box(1.8, 0.9, 0.42, 0, 0, -0.54, 'white');
      k.box(0.62, 0.42, 0.34, -0.45, 0.9, -0.54, 'graphite');
      k.cyl(0.07, 0.22, 0.25, 0.9, -0.54, 'soft', 10);
      break;
    case 'pickup':
      k.box(1.5, 0.98, 0.56, 0, 0, 0.47, 'graphite');
      k.box(1.56, 0.045, 0.64, 0, 0.98, 0.47, 'white');
      k.box(1.5, 0.9, 0.42, 0, 0, -0.54, 'white');
      k.cyl(0.018, 0.62, -0.6, 1.025, 0.47, 'graphite', 6, false);
      k.box(0.34, 0.2, 0.03, -0.6, 1.62, 0.47, 'blue');
      break;
    case 'kiosk':
      k.box(0.36, 1.02, 0.26, 0, 0, -0.04, 'graphite');
      k.box(0.44, 0.52, 0.06, 0, 0.96, 0.08, 'graphite');
      k.box(0.36, 0.42, 0.02, 0, 1.01, 0.12, 'glass', false);
      break;
    case 'display':
      k.box(1.5, 0.78, 0.9, 0, 0, 0, 'kraft');
      k.box(1.5, 0.3, 0.9, 0, 0.78, 0, 'glass');
      k.box(1.3, 0.08, 0.7, 0, 0.8, 0, 'white', false);
      break;
    case 'shelf':
      k.box(2.1, 1.7, 0.05, 0, 0, -0.275, 'kraft');
      k.box(0.05, 1.7, 0.6, -1.025, 0, 0, 'kraft');
      k.box(0.05, 1.7, 0.6, 1.025, 0, 0, 'kraft');
      for (const y of [0.3, 0.75, 1.2, 1.65]) k.box(2.0, 0.04, 0.55, 0, y, 0, 'white');
      break;
    case 'table2':
      k.cyl(0.05, 0.7, 0, 0, 0, 'graphite', 8, false);
      k.box(0.6, 0.04, 0.62, 0, 0.7, 0, 'white');
      k.chair(0, -0.52, -1);
      k.chair(0, 0.52, 1);
      break;
    case 'table4':
      k.cyl(0.06, 0.7, 0, 0, 0, 'graphite', 8, false);
      k.box(1.2, 0.04, 0.84, 0, 0.7, 0, 'white');
      for (const p of s.seatPts) k.chair(p.x, p.z, p.z > 0 ? 1 : -1);
      break;
    case 'communal':
      k.box(0.08, 0.72, 0.7, -1.0, 0, 0, 'graphite', false);
      k.box(0.08, 0.72, 0.7, 1.0, 0, 0, 'graphite', false);
      k.box(2.4, 0.05, 0.9, 0, 0.72, 0, 'white');
      for (const p of s.seatPts) k.chair(p.x, p.z, 0);
      break;
    case 'barseat':
      k.box(2.4, 1.0, 0.36, 0, 0, -0.27, 'white');
      k.box(2.4, 0.04, 0.46, 0, 1.0, -0.24, 'kraft');
      for (const p of s.seatPts) {
        k.cyl(0.03, 0.66, p.x, 0, p.z, 'graphite', 6, false);
        k.cyl(0.17, 0.05, p.x, 0.66, p.z, 'soft', 14);
      }
      break;
    case 'bench':
      k.box(2.1, 0.36, 0.5, 0, 0, 0, 'white');
      k.box(2.1, 0.07, 0.54, 0, 0.36, 0, 'soft');
      break;
    case 'plant':
      k.cyl(0.19, 0.42, 0, 0, 0, 'soft', 12);
      k.blob(0.34, 0, 0.82, 0, 'leaf');
      k.blob(0.22, 0.12, 1.12, 0.05, 'leaf');
      break;
    case 'kitchen':
      k.box(3.0, 0.95, 0.66, 0, 0, 0.72, 'graphite');
      k.box(3.06, 0.045, 0.72, 0, 0.95, 0.72, 'white');
      k.box(3.0, 1.15, 0.6, 0, 0, -0.75, 'white');
      k.box(0.8, 0.7, 0.04, -0.85, 0.25, -0.44, 'graphite');
      k.box(0.8, 0.7, 0.04, 0.2, 0.25, -0.44, 'graphite');
      k.box(0.5, 0.35, 0.4, 1.1, 1.15, -0.75, 'soft');
      break;
    case 'host':
      k.box(0.5, 1.0, 0.4, 0, 0, 0, 'graphite');
      k.box(0.56, 0.05, 0.46, 0, 1.0, 0, 'white');
      break;
  }
  return k;
}

function build(kind: FixtureKind): Built {
  const hit = cache.get(kind);
  if (hit) return hit;
  const kit = design(kind);
  const byMat = new Map<MatKey, THREE.BufferGeometry[]>();
  const edgeGeos: THREE.BufferGeometry[] = [];
  for (const p of kit.parts) {
    const list = byMat.get(p.mat) ?? [];
    list.push(p.geo);
    byMat.set(p.mat, list);
    if (p.edges) edgeGeos.push(new THREE.EdgesGeometry(p.geo, 28));
  }
  const meshes: Built['meshes'] = [];
  for (const [mat, list] of byMat) {
    const g = mergeGeometries(list.map((x) => (x.index ? x.toNonIndexed() : x)), false);
    if (g) meshes.push({ geo: g, mat });
  }
  const edges = mergeGeometries(edgeGeos, false) ?? new THREE.BufferGeometry();
  const built: Built = { meshes, edges };
  cache.set(kind, built);
  return built;
}

export interface FixtureObject extends THREE.Group {
  userData: { fid: string; kind: FixtureKind; lines: THREE.LineSegments };
}

/** 집기 하나의 3D 묶음. 원점은 집기 중심(바닥), 정면은 +z. */
export function makeFixture(kind: FixtureKind, fid: string): FixtureObject {
  const b = build(kind);
  const group = new THREE.Group() as FixtureObject;
  for (const m of b.meshes) {
    const mesh = new THREE.Mesh(m.geo, mats[m.mat]);
    mesh.castShadow = m.mat !== 'glass';
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  const lines = new THREE.LineSegments(b.edges, edgeMat);
  group.add(lines);
  group.userData = { fid, kind, lines };
  return group;
}

/** 사람 모형: 몸통 캡슐 + 머리. 키 약 1.6m */
export function personGeometry(): THREE.BufferGeometry {
  const body = new THREE.CapsuleGeometry(0.17, 0.78, 4, 12);
  body.translate(0, 0.56, 0);
  const head = new THREE.SphereGeometry(0.135, 14, 10);
  head.translate(0, 1.3, 0);
  const g = mergeGeometries([body.toNonIndexed(), head.toNonIndexed()], false)!;
  g.scale(1.1, 1.1, 1.1);
  g.computeVertexNormals();
  return g;
}

/** 길을 따라가는 납작한 띠(바닥 표시용) */
export function ribbon(pts: Array<{ x: number; z: number }>, width: number, y: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = pts.length;
  const hw = width / 2;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(n - 1, i + 1)]!;
    let dx = b.x - a.x;
    let dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const p = pts[i]!;
    pos.push(p.x - dz * hw, y, p.z + dx * hw, p.x + dz * hw, y, p.z - dx * hw);
    if (i < n - 1) {
      const k = i * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** 점선 띠: 길을 일정 간격으로 끊는다 */
export function dashedRibbon(pts: Array<{ x: number; z: number }>, width: number, y: number, dash = 0.32, gap = 0.2): THREE.BufferGeometry {
  const pieces: THREE.BufferGeometry[] = [];
  let carry = 0;
  let on = true;
  let cur: Array<{ x: number; z: number }> = pts.length > 0 ? [pts[0]!] : [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    let used = 0;
    while (used < seg - 1e-9) {
      const want = (on ? dash : gap) - carry;
      const step = Math.min(want, seg - used);
      used += step;
      carry += step;
      const t = used / seg;
      const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      if (on) cur.push(p);
      if (carry >= (on ? dash : gap) - 1e-9) {
        if (on && cur.length > 1) pieces.push(ribbon(cur, width, y));
        on = !on;
        carry = 0;
        cur = [p];
      }
    }
  }
  if (on && cur.length > 1) pieces.push(ribbon(cur, width, y));
  if (pieces.length === 0) return new THREE.BufferGeometry();
  return mergeGeometries(pieces, false) ?? new THREE.BufferGeometry();
}
