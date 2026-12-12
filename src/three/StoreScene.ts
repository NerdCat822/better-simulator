// 3D 매장 장면. React 밖에서 도는 명령형 클래스 — 배치·동선·손님 흐름을 그리고, 집기 드래그를 받는다.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { A_STATE, CELL, CF, CU, FIX, canPlace, cellF, cellU, dims, narrowestPoint, snapTo } from '../engine';
import type { Agent, Fixture, Layout, Nav, PeakSim, SweepResult } from '../engine';
import { PALETTE, dashedRibbon, edgeBadMat, edgeMat, edgeSelMat, makeFixture, personGeometry } from './models';
import type { FixtureObject } from './models';

export type ViewPreset = 'orbit' | 'iso' | 'top';

export interface SceneEvents {
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, z: number) => void;
  onSwarmHover: (cell: { f: number; scn: number } | null, x: number, y: number) => void;
  onSwarmPick: (cell: { f: number; scn: number }) => void;
}

export interface StoreOpts {
  editable: boolean;
  staff: number;
  /** 같은 배치를 다시 그리는 경우(집기만 바뀜) 카메라를 그대로 둔다 */
  keepCamera: boolean;
}

const MAX_AGENTS = 360;
const WALL_H = 1.3;
const WALL_T = 0.14;

const COL = {
  queue: new THREE.Color(0x2b2f36),
  pickup: new THREE.Color(PALETTE.blue),
  seated: new THREE.Color(0xaeb3bb),
  browse: new THREE.Color(0x5a606b),
  leaving: new THREE.Color(0xc2c6cc),
  balk: new THREE.Color(PALETTE.crit),
  hold: new THREE.Color(PALETTE.serious),
  ledOff: new THREE.Color(0xe2ded4),
  ledOn: new THREE.Color(PALETTE.blue),
  ledHot: new THREE.Color(PALETTE.serious),
  wSurv: new THREE.Color(0x9dc8f7),
  wMarg: new THREE.Color(0x338ced),
  wColl: new THREE.Color(0x1757ac),
  wPend: new THREE.Color(0x2a303b),
};

const ease = (t: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

// 1만 스웜이 차지하는 상자(판 68×70, 가장 높은 막대 약 6)와 카메라 과녁
const SWARM_MIN = new THREE.Vector3(-34, 0, -35);
const SWARM_MAX = new THREE.Vector3(34, 6.2, 35);
const SWARM_TARGET = new THREE.Vector3(0, 0.5, 0);

function label(text: string, cls: string): CSS2DObject {
  const el = document.createElement('div');
  el.className = `lbl ${cls}`;
  el.textContent = text;
  return new CSS2DObject(el);
}

function flatQuad(x0: number, z0: number, x1: number, z1: number, y: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([x0, y, z0, x1, y, z0, x0, y, z1, x1, y, z1], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  g.setIndex([0, 2, 1, 1, 2, 3]);
  return g;
}

function gridTexture(W: number, D: number): THREE.CanvasTexture {
  const px = 48; // 0.3m 한 칸
  const cv = document.createElement('canvas');
  cv.width = Math.min(4096, Math.round((W / CELL) * px));
  cv.height = Math.min(4096, Math.round((D / CELL) * px));
  const sx = cv.width / (W / CELL);
  const sz = cv.height / (D / CELL);
  const c = cv.getContext('2d')!;
  c.fillStyle = '#fdfcfa';
  c.fillRect(0, 0, cv.width, cv.height);
  const nx = Math.round(W / CELL);
  const nz = Math.round(D / CELL);
  for (let i = 0; i <= nx; i++) {
    const major = i % 3 === 0;
    c.fillStyle = major ? '#d6d1c6' : '#ebe7df';
    c.fillRect(Math.round(i * sx) - (major ? 1 : 0.5), 0, major ? 2 : 1, cv.height);
  }
  for (let j = 0; j <= nz; j++) {
    const major = j % 3 === 0;
    c.fillStyle = major ? '#d6d1c6' : '#ebe7df';
    c.fillRect(0, Math.round(j * sz) - (major ? 1 : 0.5), cv.width, major ? 2 : 1);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export interface SwarmData {
  result: SweepResult;
  sel: { f: number; scn: number };
}

export class StoreScene {
  private renderer: THREE.WebGLRenderer;
  private labels: CSS2DRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.1, 600);
  private controls: OrbitControls;
  private world = new THREE.Group();
  /** 내보내기 대상: 바닥·벽·집기 */
  private staticGroup = new THREE.Group();
  private fixtureGroup = new THREE.Group();
  private overlay = new THREE.Group();
  private dynGroup = new THREE.Group();
  private outdoor = new THREE.Group();
  private sun: THREE.DirectionalLight;
  private raycaster = new THREE.Raycaster();
  private ro: ResizeObserver;
  private raf = 0;
  private last = 0;
  private disposed = false;
  private tick: ((dt: number) => void) | null = null;

  private layout: Layout | null = null;
  private nav: Nav | null = null;
  private opts: StoreOpts = { editable: false, staff: 1, keepCamera: false };
  private sim: PeakSim | null = null;
  private fixtures = new Map<string, FixtureObject>();
  private selected: string | null = null;
  private selOutline: THREE.LineLoop | null = null;
  private selLabel: CSS2DObject | null = null;

  private agents: THREE.InstancedMesh;
  private staffMesh: THREE.InstancedMesh;
  private leds: THREE.InstancedMesh | null = null;
  private zoneDots: THREE.InstancedMesh | null = null;
  private heatTex: THREE.DataTexture | null = null;
  private heat: Float32Array | null = null;
  private heatMesh: THREE.Mesh | null = null;
  private heatOn = true;
  private heatClock = 0;
  private hotSlots = new Set<number>();
  private eventT = -1;
  private toasts: Array<{ obj: CSS2DObject; until: number }> = [];
  private perLayout: Array<{ dispose: () => void }> = [];
  /** 키 큰 벽 3면. 카메라 쪽에 선 벽은 낮게 잘라 안이 보이게 한다(돌하우스 단면). */
  private walls: Array<{ side: 'back' | 'left' | 'right'; tall: THREE.Group; stub: THREE.Group }> = [];
  private exporting = false;

  private view: ViewPreset = 'orbit';
  private camAnim: { t: number; from: THREE.Spherical; to: THREE.Spherical; fromTarget: THREE.Vector3; toTarget: THREE.Vector3 } | null = null;
  private radius = 20;

  private drag: { id: string; obj: FixtureObject; f: Fixture; ox: number; oz: number; x: number; z: number; valid: boolean; moved: boolean } | null = null;
  private down: { x: number; y: number; hit: boolean } | null = null;

  private swarm: { data: SwarmData; mesh: THREE.InstancedMesh; group: THREE.Group; target: Float32Array; delay: Float32Array; t: number; pin: THREE.Mesh; pinLabel: CSS2DObject } | null = null;
  private tmpM = new THREE.Matrix4();
  private tmpV = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private tmpS = new THREE.Vector3();

  constructor(
    private host: HTMLElement,
    labelHost: HTMLElement,
    private ev: SceneEvents,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    host.appendChild(this.renderer.domElement);
    this.labels = new CSS2DRenderer({ element: labelHost });

    this.scene.background = new THREE.Color(PALETTE.paper);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d2c4, 1.35));
    this.sun = new THREE.DirectionalLight(0xffffff, 1.9);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun, this.sun.target);

    this.scene.add(this.world);
    this.world.add(this.staticGroup, this.overlay, this.dynGroup, this.outdoor);
    this.staticGroup.add(this.fixtureGroup);

    const geo = personGeometry();
    this.agents = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75 }), MAX_AGENTS);
    this.agents.castShadow = true;
    this.agents.count = 0;
    this.agents.frustumCulled = false;
    this.agents.setColorAt(0, COL.queue);
    this.staffMesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), 8);
    this.staffMesh.castShadow = true;
    this.staffMesh.count = 0;
    this.staffMesh.frustumCulled = false;
    const staffEdge = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.3, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: PALETTE.ink }));
    staffEdge.visible = false;
    this.dynGroup.add(this.agents, this.staffMesh, staffEdge);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.autoRotateSpeed = 0.9;
    this.controls.screenSpacePanning = false;

    const el = this.renderer.domElement;
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMoveEv);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('pointerleave', this.onLeave);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.raf = requestAnimationFrame(this.loop);
  }

  // ───────────── 공개 API ─────────────

  setTick(fn: ((dt: number) => void) | null): void {
    this.tick = fn;
  }

  setSim(sim: PeakSim | null): void {
    this.sim = sim;
    this.eventT = -1;
    if (this.heat) this.heat.fill(0);
    for (const t of this.toasts) this.dynGroup.remove(t.obj);
    this.toasts = [];
  }

  setHeat(on: boolean): void {
    this.heatOn = on;
    if (this.heatMesh) this.heatMesh.visible = on;
  }

  setRevolve(on: boolean): void {
    this.controls.autoRotate = on;
  }

  setView(v: ViewPreset, instant = false): void {
    this.view = v;
    this.controls.enableRotate = v !== 'top';
    const to = this.presetSpherical(v);
    const target = this.swarm ? SWARM_TARGET.clone() : new THREE.Vector3(0, v === 'top' ? 0 : 0.5, 0.6);
    if (instant) {
      this.camAnim = null;
      this.controls.target.copy(target);
      this.camera.position.setFromSpherical(to).add(target);
      this.controls.update();
      return;
    }
    const from = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    // 짧은 쪽으로 돈다
    let d = to.theta - from.theta;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    to.theta = from.theta + d;
    this.camAnim = { t: 0, from, to, fromTarget: this.controls.target.clone(), toTarget: target };
  }

  setSelected(id: string | null): void {
    if (this.selected === id) return;
    this.applySelection(id);
  }

  setStore(layout: Layout, nav: Nav, opts: StoreOpts): void {
    const first = this.layout === null;
    const samePlate = !!this.layout && this.layout.plate.W === layout.plate.W && this.layout.plate.D === layout.plate.D && this.layout.plate.doors.length === layout.plate.doors.length;
    this.layout = layout;
    this.nav = nav;
    this.opts = opts;
    this.rebuild();
    const { W, D } = layout.plate;
    this.radius = this.fitRadius(W, D);
    if (!this.swarm) {
      this.controls.minDistance = 4;
      this.controls.maxDistance = this.radius * 2.2;
      if (first) this.setView(this.view, true);
      else if (!(opts.keepCamera && samePlate)) this.setView(this.view);
    }
    this.applySelection(this.selected && this.fixtures.has(this.selected) ? this.selected : null, true);
  }

  setSwarm(data: SwarmData | null): void {
    if (!this.swarm && data === null) return;
    if (this.swarm) {
      this.scene.remove(this.swarm.group);
      this.swarm.mesh.geometry.dispose();
      (this.swarm.mesh.material as THREE.Material).dispose();
      this.swarm.pin.geometry.dispose();
      this.swarm = null;
    }
    this.world.visible = data === null;
    (this.scene.background as THREE.Color).set(data ? 0x12151b : PALETTE.paper);
    if (!data) {
      this.controls.minDistance = 4;
      this.controls.maxDistance = this.radius * 2.2;
      this.controls.enablePan = true;
      this.setView(this.view);
      return;
    }
    this.buildSwarm(data);
    this.controls.minDistance = 14;
    this.controls.maxDistance = 240;
    this.setView(this.view === 'top' ? 'top' : this.view);
  }

  /** 스웜이 떠 있는 동안 결과가 더 채워지거나 선택이 바뀌면 다시 칠한다 */
  refreshSwarm(data: SwarmData): void {
    if (!this.swarm) return;
    this.swarm.data = data;
    this.paintSwarm(false);
  }

  exportGLB(): Promise<Blob> {
    const exporter = new GLTFExporter();
    // 내보낼 때는 벽 3면을 모두 세운다
    this.exporting = true;
    for (const w of this.walls) {
      w.tall.visible = true;
      w.stub.visible = false;
    }
    return new Promise<Blob>((resolve, reject) => {
      exporter.parse(
        this.staticGroup,
        (out) => resolve(new Blob([out as ArrayBuffer], { type: 'model/gltf-binary' })),
        (err) => reject(err instanceof Error ? err : new Error('GLB 내보내기에 실패했습니다')),
        { binary: true, onlyVisible: true },
      );
    }).finally(() => {
      this.exporting = false;
    });
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointermove', this.onMoveEv);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointercancel', this.onUp);
    el.removeEventListener('pointerleave', this.onLeave);
    this.setSwarm(null);
    this.clearLayoutObjects();
    this.controls.dispose();
    this.agents.geometry.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    el.remove();
    this.labels.domElement.replaceChildren();
  }

  // ───────────── 장면 만들기 ─────────────

  /** 가게 전체가 화면 안에 들어오는 카메라 거리 */
  private fitRadius(W: number, D: number): number {
    const R = 0.5 * Math.hypot(W, D, 2.2);
    const v = THREE.MathUtils.degToRad(this.camera.fov);
    const h = 2 * Math.atan(Math.tan(v / 2) * Math.max(0.4, this.camera.aspect));
    return (R / Math.sin(Math.min(v, h) / 2)) * 1.07;
  }

  private updateWalls(): void {
    if (this.exporting || !this.layout || this.walls.length === 0) return;
    const cx = this.camera.position.x - this.world.position.x;
    const cz = this.camera.position.z - this.world.position.z;
    const W = this.layout.plate.W;
    for (const w of this.walls) {
      const cut = w.side === 'back' ? cz < -0.05 : w.side === 'left' ? cx < -0.05 : cx > W + 0.05;
      if (w.stub.visible !== cut) {
        w.stub.visible = cut;
        w.tall.visible = !cut;
      }
    }
  }

  /**
   * 정해진 방향에서 볼 때 상자의 여덟 꼭짓점이 모두 화면에 들어오는 카메라 거리.
   * 납작하고 넓은 스웜 판은 경계 구로 재면 너무 멀어지므로 꼭짓점으로 직접 잰다.
   */
  private fitBox(phi: number, theta: number, min: THREE.Vector3, max: THREE.Vector3, target: THREE.Vector3): number {
    const u = new THREE.Vector3().setFromSphericalCoords(1, phi, theta); // 과녁 → 카메라
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), u).normalize();
    const up = new THREE.Vector3().crossVectors(u, right).normalize();
    const tv = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const th = tv * Math.max(0.4, this.camera.aspect);
    const c = new THREE.Vector3();
    let r = 0;
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).sub(target);
      const d = c.dot(u);
      r = Math.max(r, d + Math.abs(c.dot(up)) / tv, d + Math.abs(c.dot(right)) / th);
    }
    return r;
  }

  private presetSpherical(v: ViewPreset): THREE.Spherical {
    const phi = v === 'top' ? 0.0008 : v === 'iso' ? THREE.MathUtils.degToRad(54.74) : THREE.MathUtils.degToRad(this.swarm ? 50 : 56);
    const theta = v === 'top' ? 0 : v === 'iso' ? Math.PI / 4 : THREE.MathUtils.degToRad(this.swarm ? 24 : 30);
    if (this.swarm) {
      // 화면 위아래의 HUD에 가리지 않게 여유를 둔다
      const r = this.fitBox(phi, theta, SWARM_MIN, SWARM_MAX, SWARM_TARGET) * 1.12;
      this.controls.maxDistance = Math.max(240, r * 1.6);
      return new THREE.Spherical(r, phi, theta);
    }
    return new THREE.Spherical(v === 'top' ? this.radius * 0.98 : this.radius, phi, theta);
  }

  private clearLayoutObjects(): void {
    for (const d of this.perLayout) d.dispose();
    this.perLayout = [];
    const strip = (g: THREE.Group): void => {
      for (const c of [...g.children]) {
        c.traverse((o) => {
          if (o instanceof CSS2DObject) o.element.remove();
        });
        g.remove(c);
      }
    };
    strip(this.fixtureGroup);
    strip(this.overlay);
    strip(this.outdoor);
    for (const c of [...this.staticGroup.children]) if (c !== this.fixtureGroup) this.staticGroup.remove(c);
    this.fixtures.clear();
    this.walls = [];
    this.leds = null;
    this.zoneDots = null;
    this.heatMesh = null;
    this.heatTex = null;
    this.selOutline = null;
    this.selLabel = null;
  }

  private own<T extends { dispose: () => void }>(x: T): T {
    this.perLayout.push(x);
    return x;
  }

  private rebuild(): void {
    const layout = this.layout!;
    const nav = this.nav!;
    const { W, D, doors } = layout.plate;
    this.clearLayoutObjects();
    this.world.position.set(-W / 2, 0, -D / 2);

    // 조명·그림자 범위
    this.sun.position.set(-W * 0.55 - 4, 16, D * 0.5 + 7);
    this.sun.target.position.set(0, 0, 0);
    const sc = this.sun.shadow.camera;
    const ext = Math.max(W, D) * 0.9 + 4;
    sc.left = -ext;
    sc.right = ext;
    sc.top = ext;
    sc.bottom = -ext;
    sc.near = 1;
    sc.far = 60;
    sc.updateProjectionMatrix();

    // 바깥 바닥(그림자만 받는다) + 보도
    const shadowGeo = this.own(flatQuad(-12, -10, W + 12, D + 12, -0.002));
    const shadowCatcher = new THREE.Mesh(shadowGeo, this.own(new THREE.ShadowMaterial({ opacity: 0.13 })));
    shadowCatcher.receiveShadow = true;
    this.outdoor.add(shadowCatcher);
    const walkGeo = this.own(flatQuad(-1.2, D + WALL_T, W + 1.2, D + 2.6, -0.001));
    this.outdoor.add(new THREE.Mesh(walkGeo, this.own(new THREE.MeshBasicMaterial({ color: 0xf8f6f1 }))));
    const curb = this.own(dashedRibbon([{ x: -1.2, z: D + 2.6 }, { x: W + 1.2, z: D + 2.6 }], 0.02, 0.001, 0.22, 0.2));
    this.outdoor.add(new THREE.Mesh(curb, this.own(new THREE.MeshBasicMaterial({ color: 0xbfbab0 }))));

    // 바닥
    const tex = this.own(gridTexture(W, D));
    const floorMat = this.own(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 }));
    const floor = new THREE.Mesh(this.own(flatQuad(0, 0, W, D, 0)), floorMat);
    floor.receiveShadow = true;
    floor.name = 'floor';
    this.staticGroup.add(floor);

    // 벽: 잘린 단면(위는 검게)
    const wallMat = this.own(new THREE.MeshStandardMaterial({ color: 0xf6f4ee, roughness: 1 }));
    const capMat = this.own(new THREE.MeshBasicMaterial({ color: PALETTE.ink }));
    const wallInto = (into: THREE.Object3D, x0: number, z0: number, x1: number, z1: number, h: number): void => {
      const w = Math.abs(x1 - x0);
      const d = Math.abs(z1 - z0);
      if (w < 0.01 || d < 0.01) return;
      const g = this.own(new THREE.BoxGeometry(w, h, d));
      g.translate((x0 + x1) / 2, h / 2, (z0 + z1) / 2);
      const m = new THREE.Mesh(g, wallMat);
      m.castShadow = true;
      m.receiveShadow = true;
      const c = this.own(new THREE.BoxGeometry(w, 0.02, d));
      c.translate((x0 + x1) / 2, h + 0.01, (z0 + z1) / 2);
      into.add(m, new THREE.Mesh(c, capMat));
    };
    const wall = (x0: number, z0: number, x1: number, z1: number, h: number): void => wallInto(this.staticGroup, x0, z0, x1, z1, h);
    const tallWall = (side: 'back' | 'left' | 'right', x0: number, z0: number, x1: number, z1: number): void => {
      const tall = new THREE.Group();
      const stub = new THREE.Group();
      wallInto(tall, x0, z0, x1, z1, WALL_H);
      wallInto(stub, x0, z0, x1, z1, 0.14);
      stub.visible = false;
      this.staticGroup.add(tall, stub);
      this.walls.push({ side, tall, stub });
    };
    tallWall('back', -WALL_T, -WALL_T, W + WALL_T, 0);
    tallWall('left', -WALL_T, 0, 0, D + WALL_T);
    tallWall('right', W, 0, W + WALL_T, D + WALL_T);
    // 전면: 문 사이는 낮은 턱
    const sorted = [...doors].sort((a, b) => a.x - b.x);
    let cursor = 0;
    for (const d of sorted) {
      wall(cursor, D, d.x - d.w / 2, D + WALL_T, 0.42);
      cursor = d.x + d.w / 2;
    }
    wall(cursor, D, W, D + WALL_T, 0.42);
    // 문틀
    const frameMat = this.own(new THREE.MeshBasicMaterial({ color: PALETTE.ink }));
    for (const d of sorted) {
      for (const sx of [-1, 1]) {
        const g = this.own(new THREE.BoxGeometry(0.05, 2.1, 0.05));
        g.translate(d.x + (sx * d.w) / 2, 1.05, D + WALL_T / 2);
        this.staticGroup.add(new THREE.Mesh(g, frameMat));
      }
      const top = this.own(new THREE.BoxGeometry(d.w + 0.05, 0.05, 0.05));
      top.translate(d.x, 2.1, D + WALL_T / 2);
      this.staticGroup.add(new THREE.Mesh(top, frameMat));
      const tag = label(d.role === 'in' ? '입구' : d.role === 'out' ? '출구' : '출입구', 'door');
      tag.position.set(d.x, 2.32, D + WALL_T / 2);
      this.overlay.add(tag);
    }

    // 집기
    for (const f of layout.fixtures) {
      const obj = makeFixture(f.kind, f.id);
      obj.position.set(f.x, 0, f.z);
      obj.rotation.y = THREE.MathUtils.degToRad(f.rot);
      this.fixtureGroup.add(obj);
      this.fixtures.set(f.id, obj);
      if (f.kind === 'pos' || f.kind === 'pickup' || f.kind === 'kiosk' || f.kind === 'host' || f.kind === 'kitchen') {
        const names: Record<string, string> = { pos: '주문', pickup: '픽업', kiosk: '키오스크', host: '안내', kitchen: '제빵실' };
        const t = label(names[f.kind]!, 'svc');
        t.position.set(f.x, FIX[f.kind].h + 0.55, f.z);
        this.overlay.add(t);
      }
    }

    // 동선
    const line = (pts: Array<{ x: number; z: number }> | undefined, color: number, width: number): void => {
      if (!pts || pts.length < 2) return;
      const g = this.own(dashedRibbon(pts, width, 0.012));
      this.overlay.add(new THREE.Mesh(g, this.own(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }))));
    };
    line(nav.paths.toOrder.pts, PALETTE.blueInk, 0.06);
    line(nav.paths.toPickup?.pts, PALETTE.blue, 0.06);
    line(nav.paths.toExit.pts, 0x8a8f98, 0.05);

    // 줄 슬롯(LED)
    this.hotSlots = new Set<number>([...nav.conflicts.exitSlots, ...nav.conflicts.pickSlots, ...nav.conflicts.queueInZone]);
    const slots = nav.queue.slots;
    if (slots.length > 0) {
      const g = this.own(new THREE.CircleGeometry(0.15, 20).rotateX(-Math.PI / 2));
      const m = new THREE.InstancedMesh(g, this.own(new THREE.MeshBasicMaterial({ color: 0xffffff })), slots.length);
      slots.forEach((p, i) => {
        m.setMatrixAt(i, this.tmpM.makeTranslation(p.x, 0.014, p.z));
        m.setColorAt(i, COL.ledOff);
      });
      m.frustumCulled = false;
      this.overlay.add(m);
      this.leds = m;
      const rg = this.own(new THREE.RingGeometry(0.15, 0.172, 24).rotateX(-Math.PI / 2));
      const rings = new THREE.InstancedMesh(rg, this.own(new THREE.MeshBasicMaterial({ color: 0xb4afa3 })), slots.length);
      slots.forEach((p, i) => rings.setMatrixAt(i, this.tmpM.makeTranslation(p.x, 0.015, p.z)));
      rings.frustumCulled = false;
      this.overlay.add(rings);
    }
    // 픽업 대기 자리
    if (nav.pickup && nav.pickup.zone.length > 0) {
      const g = this.own(new THREE.PlaneGeometry(0.2, 0.2).rotateX(-Math.PI / 2));
      const m = new THREE.InstancedMesh(g, this.own(new THREE.MeshBasicMaterial({ color: 0xffffff })), nav.pickup.zone.length);
      nav.pickup.zone.forEach((p, i) => {
        m.setMatrixAt(i, this.tmpM.makeRotationY(Math.PI / 4).setPosition(p.x, 0.013, p.z));
        m.setColorAt(i, COL.ledOff);
      });
      m.frustumCulled = false;
      this.overlay.add(m);
      this.zoneDots = m;
    }

    // 치수: 입구 여유, 가장 좁은 통로, 줄-출구 겹침
    const dimMat = this.own(new THREE.MeshBasicMaterial({ color: PALETTE.blueInk }));
    const bar = (x0: number, z0: number, x1: number, z1: number): void => {
      const g = this.own(new THREE.BoxGeometry(Math.max(0.03, Math.abs(x1 - x0)), 0.004, Math.max(0.03, Math.abs(z1 - z0))));
      g.translate((x0 + x1) / 2, 0.02, (z0 + z1) / 2);
      this.overlay.add(new THREE.Mesh(g, dimMat));
    };
    const gap = nav.m.entryGap;
    if (gap > 0.05 && Number.isFinite(gap)) {
      const ex = nav.entrance.x + 0.62;
      bar(ex, D - gap, ex, D);
      bar(ex - 0.14, D - gap, ex + 0.14, D - gap);
      bar(ex - 0.14, D - 0.015, ex + 0.14, D - 0.015);
      const t = label(`입구 여유 ${gap.toFixed(1)}m`, gap < 1.2 ? 'warn' : 'dim');
      t.position.set(ex + 0.2, 0.25, D - gap / 2);
      this.overlay.add(t);
    }
    const narrow = narrowestPoint(nav);
    if (narrow && narrow.width < 2.4) {
      const ring = new THREE.Mesh(this.own(new THREE.RingGeometry(0.2, 0.25, 28).rotateX(-Math.PI / 2)), dimMat);
      ring.position.set(narrow.pt.x, 0.021, narrow.pt.z);
      this.overlay.add(ring);
      const t = label(`가장 좁은 통로 ${narrow.width.toFixed(1)}m`, narrow.width < 0.9 - 1e-6 ? 'warn' : 'dim');
      t.position.set(narrow.pt.x, 0.55, narrow.pt.z);
      this.overlay.add(t);
    }
    if (nav.conflicts.exitSlots.length > 0) {
      const k = nav.conflicts.exitSlots[Math.floor(nav.conflicts.exitSlots.length / 2)]!;
      const p = slots[k];
      if (p) {
        const t = label(`줄 ↔ 출구 동선 겹침 ${(nav.conflicts.exitSlots.length * 0.6).toFixed(1)}m`, 'warn');
        t.position.set(p.x, 1.95, p.z);
        this.overlay.add(t);
      }
    }
    if (!nav.ok) {
      const t = label(nav.issues[0]?.msg ?? '동선이 끊겼습니다', 'warn');
      t.position.set(W / 2, 1.6, D / 2);
      this.overlay.add(t);
    }

    // 체류 히트
    const data = new Uint8Array(nav.nx * nav.nz * 4);
    const ht = this.own(new THREE.DataTexture(data, nav.nx, nav.nz, THREE.RGBAFormat));
    ht.magFilter = THREE.NearestFilter;
    ht.minFilter = THREE.NearestFilter;
    ht.colorSpace = THREE.SRGBColorSpace;
    ht.needsUpdate = true;
    this.heatTex = ht;
    this.heat = new Float32Array(nav.nx * nav.nz);
    const hm = new THREE.Mesh(this.own(flatQuad(0, 0, nav.nx * CELL, nav.nz * CELL, 0.008)), this.own(new THREE.MeshBasicMaterial({ map: ht, transparent: true, depthWrite: false })));
    hm.visible = this.heatOn;
    this.overlay.add(hm);
    this.heatMesh = hm;

    // 직원
    const spots = nav.staffSpots;
    const n = Math.min(8, Math.max(0, this.opts.staff));
    this.staffMesh.count = n;
    for (let i = 0; i < n; i++) {
      const base = spots.length > 0 ? spots[i % spots.length]! : { x: W / 2, z: 0.6 };
      const lap = spots.length > 0 ? Math.floor(i / spots.length) : i;
      this.staffMesh.setMatrixAt(i, this.tmpM.makeTranslation(base.x + lap * 0.45, 0, base.z - lap * 0.1));
    }
    this.staffMesh.instanceMatrix.needsUpdate = true;
  }

  private applySelection(id: string | null, force = false): void {
    if (!force && this.selected === id) return;
    const prev = this.selected ? this.fixtures.get(this.selected) : null;
    if (prev) prev.userData.lines.material = edgeMat;
    if (this.selOutline) {
      this.overlay.remove(this.selOutline);
      this.selOutline.geometry.dispose();
      this.selOutline = null;
    }
    if (this.selLabel) {
      this.selLabel.element.remove();
      this.overlay.remove(this.selLabel);
      this.selLabel = null;
    }
    this.selected = id;
    const obj = id ? this.fixtures.get(id) : null;
    const f = id && this.layout ? this.layout.fixtures.find((q) => q.id === id) : null;
    if (!obj || !f) return;
    obj.userData.lines.material = edgeSelMat;
    this.placeSelMarks(f, f.x, f.z);
  }

  private placeSelMarks(f: Fixture, x: number, z: number): void {
    const [w, d] = dims(f);
    if (!this.selOutline) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 0, -0.5), new THREE.Vector3(0.5, 0, 0.5), new THREE.Vector3(-0.5, 0, 0.5)]);
      this.selOutline = new THREE.LineLoop(g, edgeSelMat);
      this.overlay.add(this.selOutline);
    }
    this.selOutline.scale.set(w + 0.08, 1, d + 0.08);
    this.selOutline.position.set(x, 0.025, z);
    if (!this.selLabel) {
      this.selLabel = label(FIX[f.kind].name, 'sel');
      this.overlay.add(this.selLabel);
    }
    this.selLabel.position.set(x, FIX[f.kind].h + 0.5, z);
  }

  // ───────────── 포인터 ─────────────

  private ndc(e: PointerEvent): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private pickFixture(e: PointerEvent): FixtureObject | null {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const hits = this.raycaster.intersectObjects(this.fixtureGroup.children, true);
    for (const h of hits) {
      if (h.object instanceof THREE.LineSegments) continue;
      let o: THREE.Object3D | null = h.object;
      while (o && !(o.userData as { fid?: string }).fid) o = o.parent;
      if (o) return o as FixtureObject;
    }
    return null;
  }

  private floorPoint(e: PointerEvent): { x: number; z: number } | null {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p)) return null;
    return { x: p.x - this.world.position.x, z: p.z - this.world.position.z };
  }

  private pickSwarm(e: PointerEvent): { f: number; scn: number } | null {
    if (!this.swarm) return null;
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const hit = this.raycaster.intersectObject(this.swarm.mesh, false)[0];
    if (!hit || hit.instanceId === undefined) return null;
    const F = this.swarm.data.result.F;
    return { f: hit.instanceId % F, scn: Math.floor(hit.instanceId / F) };
  }

  private onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    if (this.swarm) {
      this.down = { x: e.clientX, y: e.clientY, hit: false };
      return;
    }
    const obj = this.pickFixture(e);
    this.down = { x: e.clientX, y: e.clientY, hit: !!obj };
    if (!obj || !this.layout) return;
    const id = obj.userData.fid;
    const f = this.layout.fixtures.find((q) => q.id === id);
    if (!f) return;
    this.ev.onSelect(id);
    if (!this.opts.editable) return;
    const p = this.floorPoint(e);
    if (!p) return;
    this.drag = { id, obj, f, ox: p.x - f.x, oz: p.z - f.z, x: f.x, z: f.z, valid: true, moved: false };
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.renderer.domElement.style.cursor = 'grabbing';
  };

  private onMoveEv = (e: PointerEvent): void => {
    if (this.swarm) {
      if (e.buttons === 0) {
        const c = this.pickSwarm(e);
        this.ev.onSwarmHover(c, e.clientX, e.clientY);
        this.renderer.domElement.style.cursor = c ? 'pointer' : 'grab';
      }
      return;
    }
    const d = this.drag;
    if (!d || !this.layout) {
      if (e.buttons === 0 && this.opts.editable) this.renderer.domElement.style.cursor = this.pickFixture(e) ? 'grab' : '';
      return;
    }
    const p = this.floorPoint(e);
    if (!p) return;
    if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 3) d.moved = true;
    if (!d.moved) return;
    const { W, D } = this.layout.plate;
    const [w, dd] = dims(d.f);
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const x0 = Math.min(Math.max(0, snapTo(p.x - d.ox - w / 2, CELL)), Math.max(0, W - w));
    const z0 = Math.min(Math.max(0, snapTo(p.z - d.oz - dd / 2, CELL)), Math.max(0, D - dd));
    d.x = r2(x0 + w / 2);
    d.z = r2(z0 + dd / 2);
    d.valid = canPlace(this.layout, { ...d.f, x: d.x, z: d.z }, d.id);
    d.obj.position.set(d.x, d.valid ? 0.04 : 0.1, d.z);
    d.obj.userData.lines.material = d.valid ? edgeSelMat : edgeBadMat;
    this.placeSelMarks(d.f, d.x, d.z);
  };

  private onUp = (e: PointerEvent): void => {
    const d = this.drag;
    const down = this.down;
    this.down = null;
    if (this.swarm) {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) {
        const c = this.pickSwarm(e);
        if (c) this.ev.onSwarmPick(c);
      }
      return;
    }
    if (d) {
      this.drag = null;
      this.controls.enabled = true;
      this.renderer.domElement.style.cursor = '';
      try {
        this.renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        /* 이미 풀림 */
      }
      d.obj.userData.lines.material = edgeSelMat;
      if (d.moved && d.valid && (d.x !== d.f.x || d.z !== d.f.z)) {
        d.obj.position.set(d.x, 0, d.z);
        this.ev.onMove(d.id, d.x, d.z);
      } else {
        d.obj.position.set(d.f.x, 0, d.f.z);
        this.placeSelMarks(d.f, d.f.x, d.f.z);
      }
      return;
    }
    if (down && !down.hit && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) this.ev.onSelect(null);
  };

  private onLeave = (): void => {
    if (this.swarm) this.ev.onSwarmHover(null, 0, 0);
  };

  // ───────────── 매 프레임 ─────────────

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private loop = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, this.last > 0 ? (now - this.last) / 1000 : 0.016);
    this.last = now;
    this.tick?.(dt);
    if (this.camAnim) {
      const a = this.camAnim;
      a.t = Math.min(1, a.t + dt / 0.6);
      const k = ease(a.t);
      const s = new THREE.Spherical(
        THREE.MathUtils.lerp(a.from.radius, a.to.radius, k),
        THREE.MathUtils.lerp(a.from.phi, a.to.phi, k),
        THREE.MathUtils.lerp(a.from.theta, a.to.theta, k),
      );
      this.controls.target.lerpVectors(a.fromTarget, a.toTarget, k);
      this.camera.position.setFromSpherical(s).add(this.controls.target);
      if (a.t >= 1) this.camAnim = null;
    }
    this.controls.update();
    if (this.swarm) this.stepSwarm(dt);
    else {
      this.updateWalls();
      this.stepStore(dt);
    }
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  };

  private stepStore(dt: number): void {
    const sim = this.sim;
    const nav = this.nav;
    if (!nav) return;
    const m = this.tmpM;
    let n = 0;
    const put = (x: number, z: number, sy: number, s: number, color: THREE.Color): void => {
      if (n >= MAX_AGENTS) return;
      m.compose(this.tmpV.set(x, 0, z), this.tmpQ.identity(), this.tmpS.set(s, s * sy, s));
      this.agents.setMatrixAt(n, m);
      this.agents.setColorAt(n, color);
      n += 1;
    };
    if (sim) {
      const t = sim.t;
      const heat = this.heat;
      for (const a of sim.agents.values()) {
        const p = sim.posOf(a, t);
        const color = this.colorOf(a);
        const fade = a.fading ? Math.min(1, Math.max(0.05, (a.seg.t1 - t) / 0.8)) : 1;
        if (a.state === A_STATE.SEATED && a.table >= 0) {
          const tb = nav.tables[a.table];
          for (let k = 0; k < a.g; k++) {
            const seat = tb?.seats[a.seatIdx[k] ?? -1];
            if (seat) put(seat.x, seat.z, 0.74, 0.94, color);
            else put(p.x + 0.3 * k, p.z, 0.74, 0.94, color);
          }
          continue;
        }
        for (let k = 0; k < a.g; k++) {
          const ang = a.id * 2.399 + k * 2.1;
          const off = k === 0 ? 0 : 0.26;
          put(p.x + Math.cos(ang) * off, p.z + Math.sin(ang) * off, 1, 0.96 * fade, color);
        }
        if (heat && !a.fading) {
          const i = Math.floor(p.x / CELL);
          const j = Math.floor(p.z / CELL);
          if (i >= 0 && j >= 0 && i < nav.nx && j < nav.nz) heat[j * nav.nx + i] = heat[j * nav.nx + i]! + dt * a.g * (a.hold ? 3 : 1);
        }
      }
      // 줄 슬롯 LED
      if (this.leds) {
        const q = sim.queue.length;
        for (let i = 0; i < this.leds.count; i++) this.leds.setColorAt(i, i < q ? (this.hotSlots.has(i) ? COL.ledHot : COL.ledOn) : COL.ledOff);
        if (this.leds.instanceColor) this.leds.instanceColor.needsUpdate = true;
      }
      if (this.zoneDots) {
        const w = sim.pickupCount;
        const over = sim.overflow > 0;
        for (let i = 0; i < this.zoneDots.count; i++) this.zoneDots.setColorAt(i, i < w ? (over ? COL.ledHot : COL.ledOn) : COL.ledOff);
        if (this.zoneDots.instanceColor) this.zoneDots.instanceColor.needsUpdate = true;
      }
      // 이탈 말풍선
      for (const ev of sim.events) {
        if (ev.t <= this.eventT || ev.kind !== 'balk') continue;
        this.eventT = ev.t;
        if (this.toasts.length > 6) continue;
        const o = label(ev.reason ? `${ev.reason} 이탈` : '이탈', 'balk');
        o.position.set(ev.pt.x, 2.0, ev.pt.z);
        this.dynGroup.add(o);
        this.toasts.push({ obj: o, until: performance.now() + 2200 });
      }
    }
    this.agents.count = n;
    this.agents.instanceMatrix.needsUpdate = true;
    if (this.agents.instanceColor) this.agents.instanceColor.needsUpdate = true;

    const nowMs = performance.now();
    if (this.toasts.length > 0 && this.toasts[0]!.until < nowMs) {
      const done = this.toasts.shift()!;
      done.obj.element.remove();
      this.dynGroup.remove(done.obj);
    }

    // 히트 텍스처는 가끔만 올린다
    this.heatClock += dt;
    if (this.heat && this.heatTex && this.heatOn && this.heatClock > 0.2) {
      const decay = Math.exp(-this.heatClock / 40);
      this.heatClock = 0;
      const heat = this.heat;
      const data = this.heatTex.image.data as Uint8Array;
      for (let i = 0; i < heat.length; i++) {
        const v = heat[i]! * decay;
        heat[i] = v;
        const a = v <= 0.15 ? 0 : Math.min(1, v / 14);
        data[i * 4] = 244;
        data[i * 4 + 1] = 114;
        data[i * 4 + 2] = 48;
        data[i * 4 + 3] = Math.round(a * 150);
      }
      this.heatTex.needsUpdate = true;
    }
  }

  private colorOf(a: Agent): THREE.Color {
    if (a.lost || a.state === A_STATE.BALK) return COL.balk;
    if (a.hold) return COL.hold;
    switch (a.state) {
      case A_STATE.TO_PICKUP:
      case A_STATE.WAIT_PICKUP:
        return COL.pickup;
      case A_STATE.TO_SEAT:
      case A_STATE.SEATED:
        return COL.seated;
      case A_STATE.TO_BROWSE:
      case A_STATE.BROWSE:
        return COL.browse;
      case A_STATE.LEAVING:
        return COL.leaving;
      default:
        return COL.queue;
    }
  }

  // ───────────── 1만 스웜 ─────────────

  private swarmXZ(f: number, scn: number): [number, number] {
    const pitch = 0.62;
    const arch = Math.floor(f / 100);
    return [((f % 100) - 49.5) * pitch, (arch * 20 + scn - 49.5) * pitch + (arch - 2) * 1.1];
  }

  private buildSwarm(data: SwarmData): void {
    const { result } = data;
    const n = result.F * result.S;
    const g = new THREE.BoxGeometry(0.5, 1, 0.5);
    g.translate(0, 0.5, 0);
    const mesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }), n);
    mesh.frustumCulled = false;
    const group = new THREE.Group();
    const board = new THREE.Mesh(flatQuad(-34, -35, 34, 35, -0.02), new THREE.MeshBasicMaterial({ color: 0x191d25 }));
    const pin = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const pinLabel = label('', 'dark');
    group.add(board, mesh, pin, pinLabel);
    this.scene.add(group);
    this.swarm = { data, mesh, group, target: new Float32Array(n), delay: new Float32Array(n), t: 0, pin, pinLabel };
    this.paintSwarm(true);
  }

  private paintSwarm(restart: boolean): void {
    const sw = this.swarm;
    if (!sw) return;
    const { result, sel } = sw.data;
    const F = result.F;
    let max = 1;
    for (let f = 0; f < F; f++) {
      if (!result.done[f]) continue;
      for (let s = 0; s < result.S; s++) max = Math.max(max, cellF(result, s * F + f, CF.cumA));
    }
    const [sx, sz] = this.swarmXZ(sel.f, sel.scn);
    for (let f = 0; f < F; f++) {
      for (let s = 0; s < result.S; s++) {
        const i = s * F + f;
        const [x, z] = this.swarmXZ(f, s);
        let h = 0.05;
        let c = COL.wPend;
        if (result.done[f]) {
          const st = cellU(result, i, CU.statusA);
          const cum = cellF(result, i, CF.cumA);
          if (st === 2) {
            h = 0.35 + 5.5 * Math.max(0, cum / max);
            c = COL.wSurv;
          } else if (st === 1) {
            h = 0.3;
            c = COL.wMarg;
          } else {
            h = 0.08;
            c = COL.wColl;
          }
        }
        sw.target[i] = h;
        sw.delay[i] = Math.hypot(x - sx, z - sz) / 70;
        sw.mesh.setColorAt(i, c);
      }
    }
    if (sw.mesh.instanceColor) sw.mesh.instanceColor.needsUpdate = true;
    if (restart) sw.t = 0;
    else this.layoutSwarm(1e9);
    const i = sel.scn * F + sel.f;
    sw.pin.position.set(sx, 0, sz);
    sw.pin.scale.set(1, sw.target[i]! + 3.2, 1);
    sw.pinLabel.element.textContent = `STORE RUN #${String(i + 1).padStart(5, '0')} · 지금 보는 가게`;
    sw.pinLabel.position.set(sx, sw.target[i]! + 3.8, sz);
  }

  private layoutSwarm(time: number): void {
    const sw = this.swarm;
    if (!sw) return;
    const F = sw.data.result.F;
    const S = sw.data.result.S;
    const m = this.tmpM;
    for (let f = 0; f < F; f++) {
      for (let s = 0; s < S; s++) {
        const i = s * F + f;
        const [x, z] = this.swarmXZ(f, s);
        const k = ease((time - sw.delay[i]! * 0.9) / 0.55);
        m.compose(this.tmpV.set(x, 0, z), this.tmpQ.identity(), this.tmpS.set(1, Math.max(0.02, sw.target[i]! * k), 1));
        sw.mesh.setMatrixAt(i, m);
      }
    }
    sw.mesh.instanceMatrix.needsUpdate = true;
  }

  private stepSwarm(dt: number): void {
    const sw = this.swarm;
    if (!sw || sw.t > 1.7) return;
    sw.t += dt;
    this.layoutSwarm(sw.t);
  }
}
