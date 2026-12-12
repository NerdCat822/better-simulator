// 2D 평면도 + 실시간 손님 흐름. 실험실 탭에서 원안과 제안안을 나란히 놓는다.
import { useEffect, useRef } from 'react';
import { A_STATE, CELL, FIX, canPlace, dims, footprint, narrowestPoint, snapTo, toWorld } from '../engine';
import type { Agent, Fixture, Layout, Path } from '../engine';
import { useSize } from './common';
import type { LiveRun, PeakSetup } from './live';

export interface PlanProps {
  layout: Layout;
  setup: PeakSetup;
  run: LiveRun;
  /** 재생 배속(0이면 멈춤). 프레임마다 읽는다 */
  rate: React.RefObject<number>;
  tone: 'before' | 'after';
  editable?: boolean;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  onMove?: (id: string, x: number, z: number) => boolean;
  ariaLabel: string;
}

const INK = '#16181d';
const COL = {
  queue: '#2b2f36',
  pickup: '#257de0',
  seated: '#aeb3bb',
  browse: '#5a606b',
  leaving: '#c2c6cc',
  balk: '#dc3c3d',
  hold: '#f18a59',
};

const SVC_LABEL: Partial<Record<Fixture['kind'], string>> = { pos: '주문', pickup: '픽업', kiosk: 'K', host: '안내', kitchen: '제빵실' };

function colorOf(a: Agent): string {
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

interface View {
  s: number;
  ox: number;
  oy: number;
}

interface Drag {
  id: string;
  f: Fixture;
  gx: number;
  gz: number;
  x: number;
  z: number;
  valid: boolean;
  moved: boolean;
  px: number;
  py: number;
}

export function PlanCanvas(props: PlanProps) {
  const [wrapRef, size] = useSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const view = useRef<View>({ s: 1, ox: 0, oy: 0 });
  const drag = useRef<Drag | null>(null);
  const toasts = useRef<Array<{ x: number; z: number; until: number; text: string }>>([]);
  const seenEvent = useRef(-1);
  const seenSim = useRef<unknown>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || size.w < 10 || size.h < 10) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(size.w * dpr);
    cv.height = Math.round(size.h * dpr);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let last = 0;

    const frame = (now: number): void => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, last > 0 ? (now - last) / 1000 : 0.016);
      last = now;
      const p = latest.current;
      p.run.step(dt, p.rate.current ?? 0);
      draw(ctx, dpr, size.w, size.h, p, now);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h]);

  function draw(ctx: CanvasRenderingContext2D, dpr: number, w: number, h: number, p: PlanProps, now: number): void {
    const { layout, setup, run, tone } = p;
    const nav = setup.nav;
    const { W, D, doors } = layout.plate;
    const mTop = 14;
    const mSide = 16;
    const mBot = 34;
    const s = Math.min((w - 2 * mSide) / W, (h - mTop - mBot) / D);
    const ox = (w - W * s) / 2;
    const oy = mTop + (h - mTop - mBot - D * s) / 2;
    view.current = { s, ox, oy };
    const X = (x: number): number => ox + x * s;
    const Z = (z: number): number => oy + z * s;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 바닥과 격자
    ctx.fillStyle = '#fdfcfa';
    ctx.fillRect(X(0), Z(0), W * s, D * s);
    ctx.lineWidth = 1;
    const nx = Math.round(W / CELL);
    const nz = Math.round(D / CELL);
    for (let i = 1; i < nx; i++) {
      ctx.strokeStyle = i % 3 === 0 ? '#e0dcd2' : '#efece5';
      ctx.beginPath();
      ctx.moveTo(Math.round(X(i * CELL)) + 0.5, Z(0));
      ctx.lineTo(Math.round(X(i * CELL)) + 0.5, Z(D));
      ctx.stroke();
    }
    for (let j = 1; j < nz; j++) {
      ctx.strokeStyle = j % 3 === 0 ? '#e0dcd2' : '#efece5';
      ctx.beginPath();
      ctx.moveTo(X(0), Math.round(Z(j * CELL)) + 0.5);
      ctx.lineTo(X(W), Math.round(Z(j * CELL)) + 0.5);
      ctx.stroke();
    }

    // 동선
    const path = (pt: Path | null | undefined, color: string, width: number): void => {
      if (!pt || pt.pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      pt.pts.forEach((q, i) => (i === 0 ? ctx.moveTo(X(q.x), Z(q.z)) : ctx.lineTo(X(q.x), Z(q.z))));
      ctx.stroke();
      ctx.setLineDash([]);
    };
    path(nav.paths.toExit, '#a3a8b0', 1.5);
    path(nav.paths.toOrder, '#1b64be', 1.5);
    path(nav.paths.toPickup, '#257de0', 1.5);

    // 줄 슬롯
    const sim = run.sim;
    if (seenSim.current !== sim) {
      seenSim.current = sim;
      seenEvent.current = -1;
      toasts.current = [];
    }
    const qn = sim ? sim.queue.length : 0;
    const hot = new Set<number>([...nav.conflicts.exitSlots, ...nav.conflicts.pickSlots, ...nav.conflicts.queueInZone]);
    nav.queue.slots.forEach((q, i) => {
      ctx.beginPath();
      ctx.arc(X(q.x), Z(q.z), Math.max(2.5, 0.16 * s), 0, Math.PI * 2);
      ctx.fillStyle = i < qn ? (hot.has(i) ? '#f9c9b3' : '#cfe3fb') : '#f2efe8';
      ctx.fill();
      ctx.strokeStyle = hot.has(i) ? '#f18a59' : '#c4bfb3';
      ctx.lineWidth = 1;
      ctx.stroke();
    });
    if (nav.pickup) {
      ctx.fillStyle = '#e4effc';
      for (const q of nav.pickup.zone) {
        const r = Math.max(2, 0.1 * s);
        ctx.fillRect(X(q.x) - r, Z(q.z) - r, 2 * r, 2 * r);
      }
    }

    // 집기
    const dg = drag.current;
    for (const f of layout.fixtures) {
      const moving = dg && dg.id === f.id && dg.moved;
      const ff: Fixture = moving ? { ...f, x: dg.x, z: dg.z } : f;
      const r = footprint(ff);
      const spec = FIX[f.kind];
      const x = X(r.x0);
      const y = Z(r.z0);
      const rw = (r.x1 - r.x0) * s;
      const rh = (r.z1 - r.z0) * s;
      const sel = p.selected === f.id;
      if (f.kind === 'plant') {
        ctx.beginPath();
        ctx.arc(x + rw / 2, y + rh / 2, Math.min(rw, rh) * 0.42, 0, Math.PI * 2);
        ctx.fillStyle = '#c9d6c5';
        ctx.fill();
        ctx.strokeStyle = sel ? '#257de0' : '#7d927a';
        ctx.lineWidth = sel ? 2 : 1;
        ctx.stroke();
        continue;
      }
      ctx.fillStyle = spec.role === 'service' ? '#2b2f36' : spec.role === 'display' ? '#eadfcb' : '#ffffff';
      if (moving && !dg.valid) ctx.fillStyle = '#fbd5d5';
      ctx.fillRect(x, y, rw, rh);
      ctx.strokeStyle = moving && !dg.valid ? '#dc3c3d' : sel ? '#257de0' : INK;
      ctx.lineWidth = sel || moving ? 2 : 1;
      ctx.strokeRect(x + 0.5, y + 0.5, rw - 1, rh - 1);
      // 좌석
      if (spec.seatPts.length > 0) {
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#8a8f98';
        ctx.lineWidth = 1;
        for (const sp of spec.seatPts) {
          const q = toWorld(ff, sp.x, sp.z);
          ctx.beginPath();
          ctx.arc(X(q.x), Z(q.z), Math.max(2, 0.17 * s), 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      // 정면 표시(서비스 집기)
      if (spec.role === 'service') {
        const a = toWorld(ff, -spec.w / 2 + 0.1, spec.d / 2 - 0.08);
        const b = toWorld(ff, spec.w / 2 - 0.1, spec.d / 2 - 0.08);
        ctx.strokeStyle = tone === 'after' ? '#6fb0f5' : '#a3a8b0';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(X(a.x), Z(a.z));
        ctx.lineTo(X(b.x), Z(b.z));
        ctx.stroke();
        const text = SVC_LABEL[f.kind];
        if (text && rw > 16) {
          ctx.fillStyle = '#fbfaf7';
          ctx.font = `600 ${Math.max(9, Math.min(11, rw / 4))}px Pretendard Variable, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, x + rw / 2, y + rh / 2);
        }
      }
    }

    // 벽과 문
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(X(0), Z(D));
    ctx.lineTo(X(0), Z(0));
    ctx.lineTo(X(W), Z(0));
    ctx.lineTo(X(W), Z(D));
    ctx.stroke();
    const sorted = [...doors].sort((a, b) => a.x - b.x);
    let cursor = 0;
    ctx.beginPath();
    for (const d of sorted) {
      ctx.moveTo(X(cursor), Z(D));
      ctx.lineTo(X(d.x - d.w / 2), Z(D));
      cursor = d.x + d.w / 2;
    }
    ctx.moveTo(X(cursor), Z(D));
    ctx.lineTo(X(W), Z(D));
    ctx.stroke();
    ctx.font = '10px JetBrains Mono Variable, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const d of sorted) {
      ctx.strokeStyle = '#8a8f98';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(X(d.x - d.w / 2), Z(D), d.w * s, 0, Math.PI / 2);
      ctx.stroke();
      ctx.fillStyle = '#6f7580';
      ctx.fillText(d.role === 'in' ? '입구' : d.role === 'out' ? '출구' : '출입구', X(d.x), Z(D) + d.w * s * 0.35 + 6 > h - 12 ? h - 14 : Z(D) + 8);
    }

    // 가장 좁은 통로
    const narrow = narrowestPoint(nav);
    if (narrow && narrow.width < 1.5) {
      const bad = narrow.width < 0.9 - 1e-6;
      ctx.strokeStyle = bad ? '#f18a59' : '#1b64be';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(X(narrow.pt.x), Z(narrow.pt.z), Math.max(5, 0.24 * s), 0, Math.PI * 2);
      ctx.stroke();
      const label = `통로 ${narrow.width.toFixed(1)}m`;
      ctx.font = '10px JetBrains Mono Variable, monospace';
      const tw = ctx.measureText(label).width + 8;
      const lx = Math.min(Math.max(X(narrow.pt.x) + 8, 2), w - tw - 2);
      const ly = Z(narrow.pt.z) - 20;
      ctx.fillStyle = bad ? '#fff1ea' : '#fbfaf7';
      ctx.fillRect(lx, ly, tw, 14);
      ctx.strokeStyle = bad ? '#f18a59' : '#1b64be';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, ly + 0.5, tw - 1, 13);
      ctx.fillStyle = bad ? '#a3421a' : '#1b64be';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + 4, ly + 7.5);
    }

    // 직원
    const spots = nav.staffSpots;
    const rr = Math.max(3, 0.2 * s);
    for (let i = 0; i < setup.staff; i++) {
      const base = spots.length > 0 ? spots[i % spots.length]! : { x: W / 2, z: 0.6 };
      const lap = spots.length > 0 ? Math.floor(i / spots.length) : i;
      ctx.beginPath();
      ctx.arc(X(base.x + lap * 0.45), Z(base.z - lap * 0.1), rr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 손님
    if (sim) {
      const t = sim.t;
      const dot = (x: number, z: number, color: string, k: number): void => {
        ctx.beginPath();
        ctx.arc(X(x), Z(z), rr * k, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#fbfaf7';
        ctx.lineWidth = 1;
        ctx.stroke();
      };
      for (const a of sim.agents.values()) {
        const pos = sim.posOf(a, t);
        const color = colorOf(a);
        const fade = a.fading ? Math.min(1, Math.max(0.1, (a.seg.t1 - t) / 0.8)) : 1;
        if (a.state === A_STATE.SEATED && a.table >= 0) {
          const tb = nav.tables[a.table];
          for (let k = 0; k < a.g; k++) {
            const seat = tb?.seats[a.seatIdx[k] ?? -1];
            if (seat) dot(seat.x, seat.z, color, 0.9);
            else dot(pos.x + 0.3 * k, pos.z, color, 0.9);
          }
          continue;
        }
        ctx.globalAlpha = fade;
        for (let k = 0; k < a.g; k++) {
          const ang = a.id * 2.399 + k * 2.1;
          const off = k === 0 ? 0 : 0.26;
          dot(pos.x + Math.cos(ang) * off, pos.z + Math.sin(ang) * off, color, 1);
        }
        ctx.globalAlpha = 1;
      }
      for (const ev of sim.events) {
        if (ev.t <= seenEvent.current || ev.kind !== 'balk') continue;
        seenEvent.current = ev.t;
        if (toasts.current.length < 6) toasts.current.push({ x: ev.pt.x, z: Math.min(D + 0.2, ev.pt.z), until: now + 2000, text: '이탈' });
      }
    }
    toasts.current = toasts.current.filter((q) => q.until > now);
    ctx.font = '600 10px Pretendard Variable, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const q of toasts.current) {
      const k = 1 - (q.until - now) / 2000;
      ctx.globalAlpha = k < 0.75 ? 1 : 1 - (k - 0.75) / 0.25;
      const tx = Math.min(Math.max(X(q.x), 18), w - 18);
      const ty = Math.min(Z(q.z), h - 12) - 12 - k * 10;
      ctx.fillStyle = '#dc3c3d';
      ctx.fillRect(tx - 15, ty - 7, 30, 14);
      ctx.fillStyle = '#fff';
      ctx.fillText(q.text, tx, ty + 0.5);
      ctx.globalAlpha = 1;
    }

    if (!nav.ok) {
      const msg = nav.issues[0]?.msg ?? '동선이 끊겼습니다';
      ctx.font = '600 12px Pretendard Variable, sans-serif';
      const tw = ctx.measureText(msg).width + 20;
      ctx.fillStyle = '#fff1ea';
      ctx.fillRect(w / 2 - tw / 2, h / 2 - 13, tw, 26);
      ctx.strokeStyle = '#f18a59';
      ctx.lineWidth = 1;
      ctx.strokeRect(w / 2 - tw / 2 + 0.5, h / 2 - 12.5, tw - 1, 25);
      ctx.fillStyle = '#8f3712';
      ctx.fillText(msg, w / 2, h / 2 + 1);
    }
  }

  const worldOf = (e: React.PointerEvent): { x: number; z: number } => {
    const r = e.currentTarget.getBoundingClientRect();
    const v = view.current;
    return { x: (e.clientX - r.left - v.ox) / v.s, z: (e.clientY - r.top - v.oy) / v.s };
  };

  const hit = (x: number, z: number): Fixture | null => {
    const fx = latest.current.layout.fixtures;
    for (let i = fx.length - 1; i >= 0; i--) {
      const r = footprint(fx[i]!);
      if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return fx[i]!;
    }
    return null;
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const p = latest.current;
    if (e.button !== 0) return;
    const q = worldOf(e);
    if (!p.editable) return;
    const f = hit(q.x, q.z);
    p.onSelect?.(f ? f.id : null);
    if (!f) return;
    drag.current = { id: f.id, f, gx: q.x - f.x, gz: q.z - f.z, x: f.x, z: f.z, valid: true, moved: false, px: e.clientX, py: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const p = latest.current;
    const q = worldOf(e);
    const d = drag.current;
    if (!d) {
      if (p.editable) {
        e.currentTarget.style.cursor = hit(q.x, q.z) ? 'grab' : '';
      }
      return;
    }
    if (Math.hypot(e.clientX - d.px, e.clientY - d.py) > 3) d.moved = true;
    if (!d.moved) return;
    const { W, D } = p.layout.plate;
    const [w, dd] = dims(d.f);
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const x0 = Math.min(Math.max(0, snapTo(q.x - d.gx - w / 2, CELL)), Math.max(0, W - w));
    const z0 = Math.min(Math.max(0, snapTo(q.z - d.gz - dd / 2, CELL)), Math.max(0, D - dd));
    d.x = r2(x0 + w / 2);
    d.z = r2(z0 + dd / 2);
    d.valid = canPlace(p.layout, { ...d.f, x: d.x, z: d.z }, d.id);
    e.currentTarget.style.cursor = 'grabbing';
  };

  const onUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current;
    drag.current = null;
    e.currentTarget.style.cursor = '';
    if (!d) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* 이미 풀림 */
    }
    if (d.moved && d.valid && (d.x !== d.f.x || d.z !== d.f.z)) latest.current.onMove?.(d.id, d.x, d.z);
  };

  return (
    <div className="plan-wrap" ref={wrapRef}>
      <canvas ref={canvasRef} role="img" aria-label={props.ariaLabel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} style={{ touchAction: 'none' }} />
    </div>
  );
}
