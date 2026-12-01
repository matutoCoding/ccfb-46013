// Page 3: 二维光路图 (XZ meridional section). Draws the tube, every surface
// curve (conic/asphere sag), traced ray fans and supports dragging draggable
// elements (position edits -> immediate re-trace + redraw).
//
// Screen mapping (textbook telescope orientation):
//   global X -> screen horizontal (+X to the right, Newtonian fold side)
//   global Z -> screen vertical   (front/low-z at top, primary/high-z at bottom)

import { h, clear, slider, toast } from '../dom';
import { store } from '../store';
import { frameFromAxis, surfaceSag } from '../../core/math';
import { traceLayoutFan } from '../../core/trace';
import { paraxialReport } from '../../core/paraxial';
import type { OpticalSystem, RayPathResult, Surface, Vec3 } from '../../core/types';

interface View {
  scale: number; // px per mm
  ox: number; oy: number; // screen origin for global (x=0,z=0)
  w: number; h: number;
}

export function mount(root: HTMLElement): { destroy?: () => void } {
  const head = h('div', { class: 'page-head' },
    h('h1', null, '二维光路图 · 可拖拽'),
    h('p', null, '拖动发光手柄移动镜片（轴向间距 / 焦面位置），光线追迹与光路即时重算。金色为轴上光束，青色为所选视场光束，红色虚线为被遮挡/拦截的光线。'),
  );
  root.appendChild(head);

  const controls = h('div', { class: 'card', style: { marginBottom: '12px', display: 'flex', gap: '18px', flexWrap: 'wrap', alignItems: 'flex-end' } });
  root.appendChild(controls);

  const fieldWrap = h('div', { style: { minWidth: '240px', flex: '1' } });
  const fieldSlider = slider({
    label: '视场光束角度', min: 0, max: 1.2, step: 0.05, value: store.current.config === 'newtonian' ? 0.5 : 0.3,
    unit: '°', format: (v) => `${v.toFixed(2)}°`,
    onChange: (v) => { fieldAngle = v; draw(); },
  });
  fieldWrap.appendChild(fieldSlider);
  controls.appendChild(fieldWrap);

  const toggles = h('div', { class: 'row' });
  const showAxis = h('input', { type: 'checkbox', checked: true, onChange: (e: Event) => { showAxisRays = (e.target as HTMLInputElement).checked; draw(); } }) as HTMLInputElement;
  const showField = h('input', { type: 'checkbox', checked: true, onChange: (e: Event) => { showFieldRays = (e.target as HTMLInputElement).checked; draw(); } }) as HTMLInputElement;
  toggles.appendChild(h('label', { class: 'check' }, showAxis, '轴上光束'));
  toggles.appendChild(h('label', { class: 'check' }, showField, '视场光束'));
  controls.appendChild(toggles);

  const eflReadout = h('div', { class: 'badge gpu', style: { fontSize: '12px', padding: '6px 12px' } }, '');
  controls.appendChild(eflReadout);

  const canvasFrame = h('div', { class: 'canvas-frame', style: { height: '680px' } });
  const canvas = h('canvas', { style: { width: '100%', height: '100%', display: 'block', cursor: 'default' } }) as HTMLCanvasElement;
  const overlay = h('div', { class: 'canvas-overlay' }, 'XZ 子午截面 · 单位 mm');
  const hint = h('div', { class: 'canvas-hint' }, '拖动手柄调整位置');
  canvasFrame.appendChild(canvas);
  canvasFrame.appendChild(overlay);
  canvasFrame.appendChild(hint);
  root.appendChild(canvasFrame);

  let fieldAngle = store.current.config === 'newtonian' ? 0.5 : 0.3;
  let showAxisRays = true;
  let showFieldRays = true;
  let dragId: string | null = null;
  let rafPending = false;
  let view: View = { scale: 1, ox: 0, oy: 0, w: 800, h: 600 };

  function sizeCanvas(): { ctx: CanvasRenderingContext2D; w: number; h: number } {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, rect.width), h = Math.max(200, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  /** Choose the in-section transverse basis for a surface (axis lies in XZ). */
  function sectionBasis(s: Surface): Vec3 {
    const f = frameFromAxis(s.axis);
    const inXZ = (b: Vec3) => Math.hypot(b[0], b[2]);
    return inXZ(f.u) >= inXZ(f.v) ? f.u : f.v;
  }

  function computeView(sys: OpticalSystem, w: number, h: number): View {
    let zMin = Infinity, zMax = -Infinity, xMin = Infinity, xMax = -Infinity;
    const primary = sys.surfaces.find((s) => s.role === 'primary');
    if (primary) {
      zMin = Math.min(zMin, primary.center[2] - sys.tube.length);
      zMax = Math.max(zMax, primary.center[2] + 20);
      xMin = Math.min(xMin, -sys.tube.innerDiameter / 2 - 10);
      xMax = Math.max(xMax, sys.tube.innerDiameter / 2 + 10);
    }
    for (const s of sys.surfaces) {
      zMin = Math.min(zMin, s.center[2] - 30); zMax = Math.max(zMax, s.center[2] + 30);
      xMin = Math.min(xMin, s.center[0] - s.diameter / 2 - 10);
      xMax = Math.max(xMax, s.center[0] + s.diameter / 2 + 10);
    }
    // folded detector can be far +X (Newtonian)
    const img = sys.surfaces.find((s) => s.role === 'image');
    if (img) { xMin = Math.min(xMin, img.center[0] - 60); xMax = Math.max(xMax, img.center[0] + 60); }
    const pad = 46;
    const sx = (w - pad * 2) / (xMax - xMin);
    const sy = (h - pad * 2) / (zMax - zMin);
    const scale = Math.min(sx, sy);
    // center the mapped bounds
    const usedW = (xMax - xMin) * scale, usedH = (zMax - zMin) * scale;
    const ox = w / 2 - ((xMin + xMax) / 2) * scale;
    const oy = pad + (h - pad * 2 - usedH) / 2 - zMin * scale;
    return { scale, ox, oy, w, h };
  }

  const SX = (x: number, v: View) => v.ox + x * v.scale;
  const SY = (z: number, v: View) => v.oy + z * v.scale;

  function drawSurfaceCurve(ctx: CanvasRenderingContext2D, s: Surface, v: View) {
    const tb = sectionBasis(s);
    const N = 48;
    const half = s.diameter / 2;
    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = -half + (2 * half * i) / N;
      const r = Math.abs(t);
      const sag = surfaceSag(s.R, s.K, s.asphere, r);
      const gx = s.center[0] + t * tb[0] + sag * s.axis[0];
      const gy = s.center[1] + t * tb[1] + sag * s.axis[1];
      const gz = s.center[2] + t * tb[2] + sag * s.axis[2];
      const px = SX(gx, v), py = SY(gz, v);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    const color = s.color ?? '#8fd0ff';
    if (s.kind === 'refractor') {
      ctx.strokeStyle = color; ctx.lineWidth = 3.5; ctx.globalAlpha = 0.9;
      ctx.shadowColor = color; ctx.shadowBlur = 8;
    } else if (s.kind === 'detector') {
      ctx.strokeStyle = color; ctx.lineWidth = 4;
      ctx.shadowColor = color; ctx.shadowBlur = 10;
    } else {
      ctx.strokeStyle = color; ctx.lineWidth = 3;
      ctx.shadowColor = color; ctx.shadowBlur = 6;
    }
    ctx.stroke();
    ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    // vertex handle
    const hx = SX(s.center[0], v), hy = SY(s.center[2], v);
    const isDrag = s.draggable;
    ctx.beginPath(); ctx.arc(hx, hy, isDrag ? 6 : 3.5, 0, Math.PI * 2);
    ctx.fillStyle = isDrag ? '#ffffff' : color;
    ctx.fill();
    if (isDrag) {
      ctx.beginPath(); ctx.arc(hx, hy, 10, 0, Math.PI * 2);
      ctx.strokeStyle = dragId === s.id ? '#ffd479' : 'rgba(255,255,255,.35)';
      ctx.lineWidth = 1.5; ctx.stroke();
    }
    // label
    ctx.font = '11px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(230,237,247,.85)';
    ctx.textAlign = 'center';
    ctx.fillText(s.name.length > 12 ? s.name.slice(0, 12) + '…' : s.name, hx, hy - 14);
  }

  function drawTube(ctx: CanvasRenderingContext2D, sys: OpticalSystem, v: View) {
    const primary = sys.surfaces.find((s) => s.role === 'primary');
    if (!primary) return;
    const zRear = primary.center[2] + 6;
    const zFront = primary.center[2] - sys.tube.length;
    const rT = sys.tube.innerDiameter / 2;
    const xL = -rT, xR = rT;
    ctx.strokeStyle = 'rgba(120,150,190,.55)'; ctx.lineWidth = 2;
    ctx.fillStyle = 'rgba(30,48,74,.18)';
    const x0 = SX(xL, v), x1 = SX(xR, v);
    const y0 = SY(zFront, v), y1 = SY(zRear, v);
    const rx = Math.abs(x1 - x0) / 2;
    ctx.beginPath();
    ctx.roundRect(Math.min(x0, x1), y0, Math.abs(x1 - x0), y1 - y0, 10);
    ctx.fill(); ctx.stroke();
    // rim rings
    ctx.strokeStyle = 'rgba(159,176,199,.7)'; ctx.lineWidth = 3;
    for (const yy of [y0, y1]) {
      ctx.beginPath(); ctx.moveTo(Math.min(x0, x1) - 6, yy); ctx.lineTo(Math.max(x0, x1) + 6, yy); ctx.stroke();
    }
    // spider vanes at the secondary/diagonal z
    const sec = sys.surfaces.find((s) => s.role === 'secondary' || s.role === 'diagonal');
    if (sec && sys.tube.spiderVanes > 0) {
      const yv = SY(sec.center[2], v);
      ctx.strokeStyle = 'rgba(200,214,235,.5)'; ctx.lineWidth = Math.max(1, sys.tube.spiderWidth * v.scale * 0.6);
      ctx.beginPath(); ctx.moveTo(x0 + 4, yv); ctx.lineTo(x1 - 4, yv); ctx.stroke();
    }
    // Newtonian side focuser housing
    const img = sys.surfaces.find((s) => s.role === 'image');
    const diag = sys.surfaces.find((s) => s.role === 'diagonal');
    if (img && diag && sys.config === 'newtonian') {
      const fx0 = SX(rT, v), fx1 = SX(img.center[0], v);
      const fy = SY(diag.center[2], v);
      ctx.strokeStyle = 'rgba(232,200,122,.7)'; ctx.lineWidth = 2;
      ctx.strokeRect(Math.min(fx0, fx1) - 4, fy - 16 * v.scale, Math.abs(fx1 - fx0) + 8, 32 * v.scale);
    }
  }

  function drawRayPath(ctx: CanvasRenderingContext2D, p: RayPathResult, v: View, color: string, alpha: number) {
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.4;
    ctx.setLineDash(p.status === 1 ? [5, 4] : []);
    ctx.beginPath();
    for (const seg of p.segments) {
      const ax = SX(seg.a[0], v), ay = SY(seg.a[2], v);
      const bx = SX(seg.b[0], v), by = SY(seg.b[2], v);
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    // mark blocked point
    if (p.status === 1 && p.segments.length) {
      const last = p.segments[p.segments.length - 1]!;
      ctx.fillStyle = '#ff6b7a';
      ctx.beginPath(); ctx.arc(SX(last.b[0], v), SY(last.b[2], v), 3.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  function draw() {
    const sys = store.current;
    const { ctx, w, h } = sizeCanvas();
    view = computeView(sys, w, h);
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, w, h);
    // subtle grid in mm
    ctx.strokeStyle = 'rgba(120,150,190,.06)'; ctx.lineWidth = 1;
    const gridStep = 100;
    const zLo = Math.floor((-view.oy) / view.scale / gridStep) * gridStep;
    for (let z = zLo; SY(z, view) < h; z += gridStep) {
      const y = SY(z, view);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    const xLo = Math.floor((-view.ox) / view.scale / gridStep) * gridStep;
    for (let x = xLo; SX(x, view) < w; x += gridStep) {
      const px = SX(x, view);
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
    }

    drawTube(ctx, sys, view);

    // rays
    if (showAxisRays) {
      const fans = traceLayoutFan(sys, 0, 0, [-1, -0.66, -0.33, 0, 0.33, 0.66, 1]);
      for (const p of fans) drawRayPath(ctx, p, view, '#ffd479', 0.55);
    }
    if (showFieldRays && fieldAngle > 0) {
      const fans = traceLayoutFan(sys, fieldAngle, 0, [-1, -0.5, 0, 0.5, 1]);
      for (const p of fans) drawRayPath(ctx, p, view, '#5ec8ff', 0.7);
    }

    // surfaces on top
    for (const s of sys.surfaces) drawSurfaceCurve(ctx, s, view);

    // readout
    const r = paraxialReport(sys);
    eflReadout.textContent = `近轴 EFL ${r.efl.toFixed(1)} mm · 解析 ${r.analytic.toFixed(1)} · 误差 ${(r.relError * 100).toExponential(1)}%`;
    overlay.textContent = `XZ 截面 · 缩放 ${view.scale.toFixed(2)} px/mm · ${sys.name}`;
  }

  function scheduleDraw() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; draw(); });
  }

  // ---- pointer drag ----
  function hitHandle(mx: number, my: number): Surface | null {
    const sys = store.current;
    let best: Surface | null = null, bd = 14;
    for (const s of sys.surfaces) {
      if (!s.draggable) continue;
      const hx = SX(s.center[0], view), hy = SY(s.center[2], view);
      const d = Math.hypot(mx - hx, my - hy);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  canvas.addEventListener('pointerdown', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const s = hitHandle(mx, my);
    if (s) {
      dragId = s.id;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (!dragId) {
      canvas.style.cursor = hitHandle(mx, my) ? 'grab' : 'default';
      return;
    }
    const sys = store.current;
    const s = sys.surfaces.find((x) => x.id === dragId);
    if (!s) return;
    // convert screen delta to global mm using current view scale
    const dxMm = (e.movementX ?? 0) / view.scale;
    const dyMm = (e.movementY ?? 0) / view.scale; // screen down = +Z
    const axis = s.dragAxis ?? 'z';
    store.mutate((sys2) => {
      const t = sys2.surfaces.find((x) => x.id === dragId)!;
      if (axis === 'z') t.center[2] += dyMm;
      else if (axis === 'x') t.center[0] += dxMm;
      else t.center[1] += dyMm;
    });
    scheduleDraw();
  });
  const endDrag = () => { if (dragId) { dragId = null; canvas.style.cursor = 'default'; draw(); } };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  const onResize = () => draw();
  window.addEventListener('resize', onResize);

  // initial draw after layout settled
  requestAnimationFrame(() => draw());
  const ro = new ResizeObserver(() => scheduleDraw());
  ro.observe(canvas);

  return {
    destroy: () => { window.removeEventListener('resize', onResize); ro.disconnect(); },
  };
}
