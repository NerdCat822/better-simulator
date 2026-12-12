// 앱 상태. 무거운 계산은 전부 워커 풀로 보내고, 여기서는 입력·선택·결과만 쥔다.
import { create } from 'zustand';
import {
  BIZ, BIZ_ORDER, CF, CU, DISTRICTS, DISTRICT_BY_ID, FIX, N_FAM, N_SCN, SCOUT_FAMILIES,
  canPlace, cellF, cellU, defaultSite, findFreeSpot, matchAddress, mergeChunk, mergeScout, newResult, pickVetted, rankFamilies, recommendBiz, statsOf,
} from '../engine';
import type {
  AddressMatch, BizType, CellDetail, Design, DesignEval, FamRank, FamilyFan, Fixture, FixtureKind, Layout, Ops, Rot, ScoutPart, ScoutRow, Site,
  SweepResult, SweepStats, VerifyReport, Vet,
} from '../engine';
import { Cancelled, pool } from '../sim/pool';

export type TabId = 0 | 1 | 2 | 3;
export type ViewSide = 'P' | 'B';
export type WaferMode = 'after' | 'before' | 'delta' | 'strip';
export type WaferFilter = 'all' | 'rescued' | 'top' | 'choked';
export type BizMode = 'auto' | 'manual';

export interface SweepState {
  phase: 'idle' | 'running' | 'done' | 'error';
  result: SweepResult | null;
  /** 결과 배열이 제자리에서 바뀔 때마다 +1 */
  rev: number;
  stats: SweepStats | null;
  ranks: FamRank[];
  /** 순위 상위 설계안의 검증 결과와, 그중에서 고른 최적안(-1이면 아직 없음) */
  vetted: Vet[];
  best: number;
  ms: number;
  cpuMs: number;
  workers: number;
  error: string;
}

export interface ScoutState {
  phase: 'idle' | 'running' | 'done';
  rows: ScoutRow[];
  done: number;
  total: number;
  key: string;
}

export interface AppState {
  address: string;
  matches: AddressMatch[];
  site: Site;
  seed: number;
  tab: TabId;
  /** 업종을 AI 추천에 맡길지, 직접 고를지 */
  bizMode: BizMode;
  /** 추천 업종을 고르려고 정찰하는 중(아직 설계안이 없다) */
  scouting: boolean;

  sweep: SweepState;
  scout: ScoutState;

  /** 지금 들여다보는 셀 (설계안 f × 위기 scn) */
  sel: { f: number; scn: number };
  detail: CellDetail | null;
  detailLoading: boolean;
  fan: FamilyFan | null;

  /** 3D·실험실에서 만지는 작업 설계(제안안의 사본) */
  work: Design | null;
  workFam: number;
  workDirty: boolean;
  workRev: number;
  fixSel: string | null;
  evalRes: DesignEval | null;
  verify: VerifyReport | null;
  checking: boolean;

  view: ViewSide;
  regime: number;
  speed: number;
  waferMode: WaferMode;
  waferFilter: WaferFilter;
  touring: boolean;

  setTab: (t: TabId) => void;
  setAddress: (text: string) => void;
  pickDistrict: (id: string) => void;
  setSite: (patch: Partial<Site>) => void;
  setBiz: (biz: BizType) => void;
  setBizAuto: () => void;
  startSweep: (reseed?: boolean) => void;
  stopSweep: () => void;
  select: (f: number, scn: number, user?: boolean) => void;
  pickBest: () => void;
  ensureFan: () => void;

  setView: (v: ViewSide) => void;
  setRegime: (r: number) => void;
  setSpeed: (s: number) => void;
  setWaferMode: (m: WaferMode) => void;
  setWaferFilter: (f: WaferFilter) => void;
  setTouring: (on: boolean) => void;

  selectFixture: (id: string | null) => void;
  moveFixture: (id: string, x: number, z: number) => boolean;
  rotateFixture: (id: string) => boolean;
  removeFixture: (id: string) => void;
  addFixture: (kind: FixtureKind) => boolean;
  clearSeating: () => void;
  resetWork: () => void;
  setOps: (patch: Partial<Ops>) => void;
}

// ───────────────────────── 도우미 ─────────────────────────

export const SEED0 = 20260822;
const BATCH = 4;
const SCOUT_CHUNK = 10;
/** 순위 상위 몇 개를 검증 16항에 올려 최적안을 고를지 */
export const VET_N = 24;
/** 스윕 전에 보여 줄 기본 설계안(익스프레스 바, 중간 밀도) */
const DEFAULT_F = 142;

const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
export const AUTO_RUN = params.get('auto') !== '0';

export const siteKey = (s: Site, seed: number): string =>
  [s.district.id, s.biz, s.areaPy, s.budget, s.aspect, s.ownerDraw, s.loanRate, s.startMonth, seed].join('|');
const scoutKey = (s: Site, seed: number): string => [s.district.id, s.areaPy, s.budget, s.aspect, s.ownerDraw, s.loanRate, s.startMonth, seed].join('|');

export const cloneLayout = (l: Layout): Layout => ({ plate: { W: l.plate.W, D: l.plate.D, doors: l.plate.doors.map((d) => ({ ...d })) }, fixtures: l.fixtures.map((f) => ({ ...f })) });
export const cloneDesign = (d: Design): Design => ({ arch: d.arch, name: d.name, layout: cloneLayout(d.layout), ops: { ...d.ops } });

const bizParam = params.get('biz') as BizType | null;
const BIZ_FROM_URL: BizType | null = bizParam && BIZ_ORDER.includes(bizParam) ? bizParam : null;

function initialSite(): Site {
  const d = DISTRICT_BY_ID[params.get('district') ?? ''] ?? DISTRICT_BY_ID.seongsu ?? DISTRICTS[0]!;
  const site = defaultSite(d, BIZ_FROM_URL ?? 'cafe');
  const area = Number(params.get('area'));
  const budget = Number(params.get('budget'));
  if (area >= 6 && area <= 60) site.areaPy = area;
  if (budget >= 3000 && budget <= 100000) site.budget = budget;
  return site;
}

function initialTab(): TabId {
  const t = Number(params.get('tab'));
  return t >= 1 && t <= 4 ? ((t - 1) as TabId) : 0;
}

const emptySweep = (): SweepState => ({ phase: 'idle', result: null, rev: 0, stats: null, ranks: [], vetted: [], best: -1, ms: 0, cpuMs: 0, workers: 0, error: '' });
const emptyScout = (): ScoutState => ({ phase: 'idle', rows: [], done: 0, total: 0, key: '' });

// 요청 세대: 입력이 바뀌면 올려서 늦게 도착한 옛 결과를 버린다
let inputGen = 0;
let sweepGen = 0;
let checkTimer: ReturnType<typeof setTimeout> | null = null;
let launchTimer: ReturnType<typeof setTimeout> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let userPicked = false;
let sweepT0 = 0;
let sweepCpu = 0;

const detailCache = new Map<string, CellDetail>();
const fanCache = new Map<string, FamilyFan>();
const scoutCache = new Map<string, ScoutRow[]>();
const sweepCache = new Map<string, SweepState>();
let scoutFlight: { key: string; priority: number; promise: Promise<ScoutRow[]> } | null = null;
let fanFlight = '';

function remember<T>(m: Map<string, T>, k: string, v: T, cap: number): void {
  m.delete(k);
  m.set(k, v);
  if (m.size > cap) m.delete(m.keys().next().value as string);
}

const swallow = (e: unknown): void => {
  if (!(e instanceof Cancelled)) console.error(e);
};

/** 설계안 f에서 가장 아팠던(버틴 것 중 누적 손익이 가장 낮은) 위기 */
function hardestScn(r: SweepResult, f: number): number {
  let best = 0;
  let low = Infinity;
  for (let s = 1; s < r.S; s++) {
    const i = s * r.F + f;
    const c = cellF(r, i, CF.cumA);
    if (cellU(r, i, CU.statusA) > 0 && c < low) {
      low = c;
      best = s;
    }
  }
  return best;
}

// ───────────────────────── 스토어 ─────────────────────────

export const useApp = create<AppState>((set, get) => {
  /** 지금 선택한 셀의 상세를 가져온다 */
  function loadDetail(): void {
    const { site, seed, sel } = get();
    const g = inputGen;
    const key = `${siteKey(site, seed)}|${sel.f}|${sel.scn}`;
    const hit = detailCache.get(key);
    if (hit) {
      applyDetail(hit);
      return;
    }
    set({ detailLoading: true });
    pool()
      .run({ kind: 'inspect', site, seed, f: sel.f, scn: sel.scn }, { priority: 10, group: 'inspect' })
      .then((d) => {
        remember(detailCache, key, d, 80);
        const now = get();
        if (g !== inputGen || now.sel.f !== d.f || now.sel.scn !== d.scn) return;
        applyDetail(d);
      })
      .catch(swallow);
  }

  function applyDetail(d: CellDetail): void {
    const st = get();
    const patch: Partial<AppState> = { detail: d, detailLoading: false };
    const fresh = st.workFam !== d.f || !st.work;
    if (fresh) {
      patch.work = cloneDesign(d.prop);
      patch.workFam = d.f;
      patch.workDirty = false;
      patch.workRev = st.workRev + 1;
      patch.fixSel = null;
      patch.evalRes = null;
      patch.verify = null;
      patch.fan = null;
    }
    set(patch);
    if (fresh) scheduleCheck(0);
    get().ensureFan();
  }

  /** 작업 설계를 검증 16항 + 위기 20종에 다시 돌린다 */
  function scheduleCheck(delay = 320): void {
    if (checkTimer) clearTimeout(checkTimer);
    set({ checking: true });
    checkTimer = setTimeout(() => {
      checkTimer = null;
      const { site, seed, work, workRev } = get();
      if (!work) return;
      const g = inputGen;
      const p = pool();
      p.cancel('check');
      const design = cloneDesign(work);
      Promise.all([
        p.run({ kind: 'verify', site, seed, design }, { priority: 9, group: 'check' }),
        p.run({ kind: 'evaluate', site, seed, design }, { priority: 9, group: 'check' }),
      ])
        .then(([verify, evalRes]) => {
          if (g === inputGen && get().workRev === workRev) set({ verify, evalRes, checking: false });
        })
        .catch(swallow);
    }, delay);
  }

  /** 업종 4종 정찰. 같은 입력의 정찰이 이미 돌고 있으면 그 결과를 같이 기다린다 */
  function ensureScout(priority: number): Promise<ScoutRow[]> {
    const { site, seed } = get();
    const key = scoutKey(site, seed);
    const hit = scoutCache.get(key);
    if (hit) {
      set({ scout: { phase: 'done', rows: hit, done: 1, total: 1, key } });
      return Promise.resolve(hit);
    }
    if (scoutFlight && scoutFlight.key === key && scoutFlight.priority >= priority) return scoutFlight.promise;
    pool().cancel('scout');
    const jobs: Array<{ biz: BizType; fams: number[] }> = [];
    for (const biz of BIZ_ORDER) for (let i = 0; i < SCOUT_FAMILIES.length; i += SCOUT_CHUNK) jobs.push({ biz, fams: SCOUT_FAMILIES.slice(i, i + SCOUT_CHUNK) });
    const parts: ScoutPart[] = [];
    const perBiz = Math.ceil(SCOUT_FAMILIES.length / SCOUT_CHUNK);
    const rowsNow = (): ScoutRow[] =>
      BIZ_ORDER.map((b) => parts.filter((q) => q.biz === b))
        .filter((ps) => ps.length === perBiz)
        .map((ps) => mergeScout(ps));
    const mine = (): boolean => scoutFlight !== null && scoutFlight.promise === promise;
    set({ scout: { phase: 'running', rows: [], done: 0, total: jobs.length, key } });
    const promise: Promise<ScoutRow[]> = Promise.all(
      jobs.map((j) =>
        pool()
          .run({ kind: 'scout', site, seed, biz: j.biz, fams: j.fams }, { priority, group: 'scout' })
          .then((part) => {
            parts.push(part);
            if (mine()) set({ scout: { phase: 'running', rows: rowsNow(), done: parts.length, total: jobs.length, key } });
          }),
      ),
    ).then(() => {
      const rows = rowsNow();
      remember(scoutCache, key, rows, 12);
      if (mine()) {
        scoutFlight = null;
        set({ scout: { phase: 'done', rows, done: jobs.length, total: jobs.length, key } });
      }
      return rows;
    });
    scoutFlight = { key, priority, promise };
    promise.catch(() => {
      if (mine()) scoutFlight = null;
    });
    return promise;
  }

  function flush(final = false): void {
    const sw = get().sweep;
    if (!sw.result) return;
    const done = sw.result.nDone >= sw.result.F;
    const next: SweepState = {
      ...sw,
      rev: sw.rev + 1,
      stats: statsOf(sw.result),
      ranks: done || final ? rankFamilies(sw.result) : sw.ranks,
      phase: done ? 'done' : sw.phase,
      ms: performance.now() - sweepT0,
      cpuMs: sweepCpu,
    };
    set({ sweep: next });
    if (done) remember(sweepCache, siteKey(get().site, get().seed), next, 6);
  }

  /** 순위 상위 설계안을 검증 전용 작업에 올려, 검증을 통과한 것 가운데 가장 높은 순위를 최적안으로 삼는다 */
  function vetTop(): void {
    const { site, seed, sweep } = get();
    const top = sweep.ranks.slice(0, VET_N);
    const g = inputGen;
    const sg = sweepGen;
    const done = (vetted: Vet[]): void => {
      if (g !== inputGen || sg !== sweepGen) return;
      const next: SweepState = { ...get().sweep, vetted, best: vetted.length > 0 ? pickVetted(vetted) : (top[0]?.f ?? -1) };
      set({ sweep: next });
      if (next.phase === 'done') remember(sweepCache, siteKey(site, seed), next, 6);
      if (!userPicked) get().pickBest();
    };
    if (top.length === 0) return;
    Promise.all(top.map((r) => pool().run({ kind: 'vet', site, seed, f: r.f }, { priority: 7, group: 'vet' })))
      .then(done)
      .catch((e: unknown) => {
        if (e instanceof Cancelled) return;
        console.error(e);
        done([]);
      });
  }

  function launch(): void {
    if (launchTimer) clearTimeout(launchTimer);
    launchTimer = null;
    const p = pool();
    p.cancel('sweep');
    p.cancel('vet');
    sweepGen += 1;
    const g = sweepGen;
    const { site, seed } = get();
    const result = newResult(N_FAM, seed);
    sweepT0 = performance.now();
    sweepCpu = 0;
    set({ sweep: { ...emptySweep(), phase: 'running', result, workers: p.size } });

    const batches: number[] = [];
    for (let f0 = 0; f0 < N_FAM; f0 += BATCH) batches.push(f0);
    // 고르게 흩어진 순서로 채워 웨이퍼가 한쪽부터 차지 않게 한다
    const n = batches.length;
    const order = batches.map((_, k) => batches[(k * 47) % n]!);

    for (const f0 of order) {
      p.run({ kind: 'sweep', site, seed, f0, f1: Math.min(N_FAM, f0 + BATCH) }, { priority: 0, group: 'sweep' })
        .then(({ chunk, ms }) => {
          if (g !== sweepGen || get().sweep.result !== result) return;
          mergeChunk(result, chunk);
          sweepCpu += ms;
          if (result.nDone >= result.F) {
            if (flushTimer) clearTimeout(flushTimer);
            flushTimer = null;
            flush(true);
            vetTop();
          } else if (!flushTimer) {
            flushTimer = setTimeout(() => {
              flushTimer = null;
              if (g === sweepGen) flush();
            }, 120);
          }
        })
        .catch((e: unknown) => {
          if (e instanceof Cancelled || g !== sweepGen) return;
          console.error(e);
          set({ sweep: { ...get().sweep, phase: 'error', error: e instanceof Error ? e.message.split('\n')[0]! : String(e) } });
        });
    }
  }

  /** 입력이 정해졌다 — 옛 결과를 버리고 (필요하면 업종부터 고른 뒤) 설계안을 불러오고 스윕을 건다 */
  function begin(autoRun: boolean): void {
    const p = pool();
    p.cancel('sweep');
    p.cancel('inspect');
    p.cancel('check');
    p.cancel('vet');
    inputGen += 1;
    sweepGen += 1;
    userPicked = false;
    if (flushTimer) clearTimeout(flushTimer);
    if (launchTimer) clearTimeout(launchTimer);
    if (checkTimer) clearTimeout(checkTimer);
    flushTimer = null;
    launchTimer = null;
    checkTimer = null;
    set({
      sweep: emptySweep(), sel: { f: DEFAULT_F, scn: 0 }, detail: null, detailLoading: false, fan: null, work: null, workFam: -1, workDirty: false,
      fixSel: null, evalRes: null, verify: null, checking: false, touring: false, view: 'P',
    });
    const g = inputGen;

    const go = (delay: number): void => {
      loadDetail();
      const hit = sweepCache.get(siteKey(get().site, get().seed));
      if (hit) {
        set({ sweep: hit });
        if (hit.best >= 0) get().pickBest();
        else vetTop();
      } else if (autoRun) {
        launchTimer = setTimeout(launch, delay);
      }
    };

    if (get().bizMode === 'auto') {
      set({ scouting: true });
      ensureScout(5)
        .then((rows) => {
          if (g !== inputGen) return;
          const best = recommendBiz(rows);
          if (best && best !== get().site.biz) set({ site: { ...get().site, biz: best } });
          set({ scouting: false });
          go(0);
        })
        .catch(swallow);
    } else {
      set({ scouting: false });
      go(400);
      ensureScout(-1).catch(swallow);
    }
  }

  function editWork(fn: (l: Layout) => Layout | null): boolean {
    const { work } = get();
    if (!work) return false;
    const next = fn(work.layout);
    if (!next) return false;
    set({ work: { ...work, layout: next }, workDirty: true, workRev: get().workRev + 1, view: 'P' });
    scheduleCheck();
    return true;
  }

  // 첫 화면
  setTimeout(() => begin(AUTO_RUN), 0);

  return {
    address: '',
    matches: [],
    site: initialSite(),
    seed: SEED0,
    tab: initialTab(),
    bizMode: BIZ_FROM_URL ? 'manual' : 'auto',
    scouting: !BIZ_FROM_URL,
    sweep: emptySweep(),
    scout: emptyScout(),
    sel: { f: DEFAULT_F, scn: 0 },
    detail: null,
    detailLoading: false,
    fan: null,
    work: null,
    workFam: -1,
    workDirty: false,
    workRev: 0,
    fixSel: null,
    evalRes: null,
    verify: null,
    checking: false,
    view: 'P',
    regime: 0,
    speed: 4,
    waferMode: 'after',
    waferFilter: 'all',
    touring: false,

    setTab: (tab) => {
      set({ tab });
      get().ensureFan();
    },

    setAddress: (text) => {
      const matches = matchAddress(text);
      set({ address: text, matches });
      const top = matches[0];
      if (top && top.score >= 4 && top.district.id !== get().site.district.id) get().setSite({ district: top.district });
    },

    pickDistrict: (id) => {
      const d = DISTRICT_BY_ID[id];
      if (!d) return;
      set({ address: '', matches: [] });
      if (d.id !== get().site.district.id) get().setSite({ district: d });
    },

    setSite: (patch) => {
      const next = { ...get().site, ...patch };
      if (siteKey(next, 0) === siteKey(get().site, 0)) return;
      set({ site: next });
      begin(AUTO_RUN);
    },

    setBiz: (biz) => {
      const st = get();
      if (st.bizMode === 'manual' && st.site.biz === biz) return;
      set({ bizMode: 'manual', site: { ...st.site, biz } });
      begin(AUTO_RUN);
    },

    setBizAuto: () => {
      if (get().bizMode === 'auto') return;
      set({ bizMode: 'auto' });
      begin(AUTO_RUN);
    },

    startSweep: (reseed = false) => {
      if (reseed) {
        set({ seed: get().seed + 1 });
        begin(true);
        return;
      }
      if (get().scouting) return;
      launch();
    },

    stopSweep: () => {
      pool().cancel('sweep');
      sweepGen += 1;
      if (launchTimer) clearTimeout(launchTimer);
      if (flushTimer) clearTimeout(flushTimer);
      launchTimer = null;
      flushTimer = null;
      const sw = get().sweep;
      if (sw.phase === 'running') {
        set({ sweep: { ...sw, phase: 'idle', rev: sw.rev + 1, stats: sw.result ? statsOf(sw.result) : null, ranks: sw.result ? rankFamilies(sw.result) : [] } });
      }
    },

    select: (f, scn, user = true) => {
      if (user) userPicked = true;
      const cur = get().sel;
      if (cur.f === f && cur.scn === scn && get().detail) return;
      set({ sel: { f, scn } });
      loadDetail();
    },

    pickBest: () => {
      const { sweep } = get();
      const f = sweep.best >= 0 ? sweep.best : sweep.ranks[0]?.f;
      if (f === undefined || !sweep.result) return;
      get().select(f, hardestScn(sweep.result, f), false);
    },

    ensureFan: () => {
      const { site, seed, sel, fan, scouting } = get();
      if (scouting || (fan && fan.f === sel.f)) return;
      const key = `${siteKey(site, seed)}|${sel.f}`;
      const hit = fanCache.get(key);
      if (hit) {
        set({ fan: hit });
        return;
      }
      if (fanFlight === key) return;
      fanFlight = key;
      const g = inputGen;
      pool()
        .run({ kind: 'fan', site, seed, f: sel.f }, { priority: 8, group: 'inspect' })
        .then((res) => {
          remember(fanCache, key, res, 24);
          if (g === inputGen && get().sel.f === res.f) set({ fan: res });
        })
        .catch(swallow)
        .finally(() => {
          if (fanFlight === key) fanFlight = '';
        });
    },

    setView: (view) => set({ view, fixSel: view === 'B' ? null : get().fixSel }),
    setRegime: (regime) => set({ regime }),
    setSpeed: (speed) => set({ speed }),
    setWaferMode: (waferMode) => set({ waferMode }),
    setWaferFilter: (waferFilter) => set({ waferFilter }),
    setTouring: (touring) => set({ touring }),

    selectFixture: (fixSel) => set({ fixSel }),

    moveFixture: (id, x, z) =>
      editWork((l) => {
        const f = l.fixtures.find((q) => q.id === id);
        if (!f) return null;
        const moved: Fixture = { ...f, x, z };
        if (!canPlace(l, moved, id)) return null;
        return { plate: l.plate, fixtures: l.fixtures.map((q) => (q.id === id ? moved : q)) };
      }),

    rotateFixture: (id) =>
      editWork((l) => {
        const f = l.fixtures.find((q) => q.id === id);
        if (!f) return null;
        // 90°씩 돌려 보다가 놓을 수 있는 첫 방향을 쓴다
        for (let k = 1; k <= 3; k++) {
          const turned: Fixture = { ...f, rot: ((f.rot + 90 * k) % 360) as Rot };
          if (canPlace(l, turned, id)) return { plate: l.plate, fixtures: l.fixtures.map((q) => (q.id === id ? turned : q)) };
        }
        return null;
      }),

    removeFixture: (id) => {
      editWork((l) => ({ plate: l.plate, fixtures: l.fixtures.filter((q) => q.id !== id) }));
      if (get().fixSel === id) set({ fixSel: null });
    },

    addFixture: (kind) => {
      let added: string | null = null;
      const ok = editWork((l) => {
        const spot = findFreeSpot(l, kind);
        if (!spot) return null;
        added = spot.id;
        return { plate: l.plate, fixtures: [...l.fixtures, spot] };
      });
      if (ok && added) set({ fixSel: added });
      return ok;
    },

    clearSeating: () => {
      const flow = BIZ[get().site.biz].flow;
      editWork((l) => ({
        plate: l.plate,
        fixtures: l.fixtures.filter((q) => (flow === 'browse' ? q.kind !== 'display' : FIX[q.kind].seats === 0)),
      }));
      set({ fixSel: null });
    },

    resetWork: () => {
      const { detail } = get();
      if (!detail) return;
      set({ work: cloneDesign(detail.prop), workDirty: false, workRev: get().workRev + 1, fixSel: null });
      scheduleCheck(0);
    },

    setOps: (patch) => {
      const { work } = get();
      if (!work) return;
      set({ work: { ...work, ops: { ...work.ops, ...patch } }, workDirty: true, workRev: get().workRev + 1 });
      scheduleCheck();
    },
  };
});

/** 셀 번호 → 화면에 쓰는 실행 번호 (#00001 ~ #10000) */
export const runNo = (f: number, scn: number): number => scn * N_FAM + f + 1;
export const cellIndex = (f: number, scn: number): number => scn * N_FAM + f;
export { N_FAM, N_SCN };
