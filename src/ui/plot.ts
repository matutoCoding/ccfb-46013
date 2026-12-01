// Canvas plotting primitives for the analysis pages.

export interface XY { x: number; y: number }
export interface LineSeries {
  label: string;
  color: string;
  points: XY[];
  width?: number;
  dash?: number[];
  markers?: boolean;
}

function prep(canvas: HTMLCanvasElement, cssH: number): { ctx: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(80, canvas.clientWidth || canvas.parentElement?.clientWidth || 600);
  const h = cssH;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function niceStep(range: number, targetTicks: number): number {
  const raw = range / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
  return step * mag;
}

export function lineChart(
  canvas: HTMLCanvasElement,
  opts: {
    series: LineSeries[];
    xLabel?: string; yLabel?: string;
    xMin?: number; xMax?: number; yMin?: number; yMax?: number;
    thresholds?: Array<{ y: number; color: string; label?: string }>;
    legend?: boolean;
    height?: number;
    yFormat?: (v: number) => string;
    xFormat?: (v: number) => string;
    grid?: boolean;
  },
): void {
  const H = opts.height ?? 220;
  const { ctx, w, h } = prep(canvas, H);
  const ml = 58, mr = 14, mt = 12, mb = 34;
  const pw = w - ml - mr, ph = h - mt - mb;

  let x0 = opts.xMin ?? Infinity, x1 = opts.xMax ?? -Infinity;
  let y0 = opts.yMin ?? Infinity, y1 = opts.yMax ?? -Infinity;
  for (const s of opts.series) for (const p of s.points) {
    if (Number.isFinite(p.x)) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); }
    if (Number.isFinite(p.y)) { y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  }
  for (const t of opts.thresholds ?? []) { y0 = Math.min(y0, t.y); y1 = Math.max(y1, t.y); }
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) return;
  if (x0 === x1) { x0 -= 1; x1 += 1; }
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const yPad = (y1 - y0) * 0.08;
  if (opts.yMin === undefined) y0 -= yPad;
  if (opts.yMax === undefined) y1 += yPad;

  const X = (x: number) => ml + ((x - x0) / (x1 - x0)) * pw;
  const Y = (y: number) => mt + ph - ((y - y0) / (y1 - y0)) * ph;
  const yFmt = opts.yFormat ?? ((v) => v.toFixed(2));
  const xFmt = opts.xFormat ?? ((v) => v.toFixed(1));

  // grid + ticks
  ctx.font = '10.5px Consolas, monospace';
  ctx.lineWidth = 1;
  if (opts.grid !== false) {
    const ys = niceStep(y1 - y0, 5);
    const yStart = Math.ceil(y0 / ys) * ys;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let y = yStart; y <= y1 + 1e-9; y += ys) {
      const py = Y(y);
      ctx.strokeStyle = 'rgba(120,150,190,0.12)';
      ctx.beginPath(); ctx.moveTo(ml, py); ctx.lineTo(ml + pw, py); ctx.stroke();
      ctx.fillStyle = '#6b7d96';
      ctx.fillText(yFmt(y), ml - 7, py);
    }
    const xs = niceStep(x1 - x0, 7);
    const xStart = Math.ceil(x0 / xs) * xs;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let x = xStart; x <= x1 + 1e-9; x += xs) {
      const px = X(x);
      ctx.strokeStyle = 'rgba(120,150,190,0.10)';
      ctx.beginPath(); ctx.moveTo(px, mt); ctx.lineTo(px, mt + ph); ctx.stroke();
      ctx.fillStyle = '#6b7d96';
      ctx.fillText(xFmt(x), px, mt + ph + 6);
    }
  }
  // axes
  ctx.strokeStyle = '#263449'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(ml, mt); ctx.lineTo(ml, mt + ph); ctx.lineTo(ml + pw, mt + ph); ctx.stroke();

  // zero line
  if (y0 < 0 && y1 > 0) {
    ctx.strokeStyle = 'rgba(159,176,199,0.4)'; ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(ml, Y(0)); ctx.lineTo(ml + pw, Y(0)); ctx.stroke();
    ctx.setLineDash([]);
  }
  // thresholds
  for (const t of opts.thresholds ?? []) {
    ctx.strokeStyle = t.color; ctx.lineWidth = 1.4; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(ml, Y(t.y)); ctx.lineTo(ml + pw, Y(t.y)); ctx.stroke();
    ctx.setLineDash([]);
    if (t.label) {
      ctx.fillStyle = t.color; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.font = '10.5px sans-serif';
      ctx.fillText(t.label, ml + 6, Y(t.y) - 2);
    }
  }

  // series
  for (const s of opts.series) {
    if (s.points.length < 2) continue;
    ctx.strokeStyle = s.color; ctx.lineWidth = s.width ?? 2;
    ctx.setLineDash(s.dash ?? []);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    let started = false;
    for (const p of s.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { started = false; continue; }
      const px = X(p.x), py = Y(p.y);
      if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (s.markers) {
      ctx.fillStyle = s.color;
      for (const p of s.points) {
        if (!Number.isFinite(p.y)) continue;
        ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), 2.6, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  // axis labels
  ctx.fillStyle = '#9fb0c7'; ctx.font = '11.5px sans-serif';
  if (opts.xLabel) { ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillText(opts.xLabel, ml + pw / 2, h - 4); }
  if (opts.yLabel) {
    ctx.save(); ctx.translate(13, mt + ph / 2); ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(opts.yLabel, 0, 0); ctx.restore();
  }

  // legend
  if (opts.legend !== false && opts.series.length > 1) {
    let lx = ml + 10;
    ctx.font = '11.5px sans-serif'; ctx.textBaseline = 'middle';
    for (const s of opts.series) {
      ctx.strokeStyle = s.color; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(lx, mt + 8); ctx.lineTo(lx + 16, mt + 8); ctx.stroke();
      ctx.fillStyle = '#dbe6f5'; ctx.textAlign = 'left';
      ctx.fillText(s.label, lx + 21, mt + 8);
      lx += ctx.measureText(s.label).width + 48;
    }
  }
}

/** Spot diagram: detector hit points centered on centroid, auto-scaled. */
export function spotPlot(
  canvas: HTMLCanvasElement,
  data: { ix: Float64Array; iy: Float64Array; status: Uint8Array; count: number },
  opts: { airYRadiusMm?: number; color?: string; height?: number; title?: string } = {},
): { rms: number; geo: number; n: number } {
  const H = opts.height ?? 170;
  const { ctx, w, h } = prep(canvas, H);
  let n = 0, sx = 0, sy = 0;
  for (let i = 0; i < data.count; i++) if (data.status[i] === 0) { n++; sx += data.ix[i]!; sy += data.iy[i]!; }
  if (n === 0) {
    ctx.fillStyle = '#6b7d96'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('无命中光线（检查遮挡/视场）', w / 2, h / 2);
    return { rms: Infinity, geo: Infinity, n: 0 };
  }
  const cx = sx / n, cy = sy / n;
  let maxR = 0, s2 = 0;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < data.count; i++) if (data.status[i] === 0) {
    const x = data.ix[i]! - cx, y = data.iy[i]! - cy;
    pts.push([x, y]);
    const r = Math.hypot(x, y);
    if (r > maxR) maxR = r;
    s2 += r * r;
  }
  const rms = Math.sqrt(s2 / n);
  const scale = (Math.min(w, h) - 24) / 2 / Math.max(maxR * 1.12, rms * 3, 1e-6);
  const ox = w / 2, oy = h / 2;
  const color = opts.color ?? '#6fe3ff';

  // background crosshair + rings
  ctx.strokeStyle = 'rgba(120,150,190,0.18)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(ox - (w / 2 - 8), oy); ctx.lineTo(ox + (w / 2 - 8), oy);
  ctx.moveTo(ox, oy - (h / 2 - 8)); ctx.lineTo(ox, oy + (h / 2 - 8)); ctx.stroke();
  for (const f of [0.25, 0.5, 1]) {
    ctx.strokeStyle = 'rgba(120,150,190,0.10)';
    ctx.beginPath(); ctx.arc(ox, oy, maxR * scale * f, 0, Math.PI * 2); ctx.stroke();
  }
  // Airy reference circle
  if (opts.airYRadiusMm && opts.airYRadiusMm > 0) {
    ctx.strokeStyle = 'rgba(255,200,87,0.8)'; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.arc(ox, oy, opts.airYRadiusMm * scale, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
  }
  // points (batch fill for speed)
  ctx.fillStyle = color;
  const dotR = pts.length > 8000 ? 0.7 : pts.length > 2000 ? 1.0 : 1.5;
  for (const [x, y] of pts) {
    ctx.globalAlpha = pts.length > 4000 ? 0.35 : 0.75;
    ctx.beginPath();
    ctx.arc(ox + x * scale, oy - y * scale, dotR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // centroid marker
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(ox, oy, 3, 0, Math.PI * 2); ctx.stroke();
  // scale bar
  const barMm = maxR > 0 ? niceScaleBar(maxR) : 0;
  if (barMm > 0) {
    const px = barMm * scale;
    ctx.strokeStyle = '#dbe6f5'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(14, h - 12); ctx.lineTo(14 + px, h - 12); ctx.stroke();
    ctx.fillStyle = '#9fb0c7'; ctx.font = '10px Consolas'; ctx.textAlign = 'left';
    ctx.fillText(`${barMm} mm`, 14, h - 16);
  }
  return { rms, geo: maxR, n };
}

function niceScaleBar(maxR: number): number {
  const raw = maxR * 0.4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

/** Paint a grayscale Float32 image (0..1) into a square canvas. */
export function grayImage(canvas: HTMLCanvasElement, gray: Float32Array, n: number, opts: { invert?: boolean; height?: number } = {}): void {
  const H = opts.height ?? (canvas.clientHeight || 320);
  const { ctx, w, h } = prep(canvas, H);
  const img = ctx.createImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    let v = Math.max(0, Math.min(1, gray[i]!));
    if (opts.invert) v = 1 - v;
    const g = Math.round(255 * Math.pow(v, 0.95));
    const o = i * 4;
    img.data[o] = g; img.data[o + 1] = g; img.data[o + 2] = Math.min(255, g + 5); img.data[o + 3] = 255;
  }
  // draw scaled to fit (canvas backing is w*dpr x h*dpr; draw the n×n image covering)
  const off = document.createElement('canvas');
  off.width = n; off.height = n;
  off.getContext('2d')!.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  const side = Math.min(w, h);
  ctx.drawImage(off, (w - side) / 2, (h - side) / 2, side, side);
}

/** Paint a PSF intensity array with log stretch + hot colormap. */
export function psfImage(canvas: HTMLCanvasElement, psf: Float32Array, n: number, opts: { height?: number; logFloor?: number } = {}): void {
  const H = opts.height ?? 420;
  const { ctx, w, h } = prep(canvas, H);
  const floor = opts.logFloor ?? 1e-4;
  const img = ctx.createImageData(n, n);
  const logMax = Math.log10(1 + 1 / floor);
  for (let i = 0; i < n * n; i++) {
    const v = psf[i]!;
    let t = Math.log10(1 + v / floor) / logMax;
    t = Math.pow(Math.max(0, Math.min(1, t)), 0.7);
    const r = Math.min(255, 255 * Math.pow(t, 0.85));
    const g = Math.min(255, 255 * Math.pow(Math.max(0, t - 0.22) / 0.78, 1.15) * 0.95);
    const b = Math.min(255, 255 * Math.pow(Math.max(0, t - 0.55) / 0.45, 1.1));
    const o = i * 4;
    img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
  }
  const off = document.createElement('canvas');
  off.width = n; off.height = n;
  off.getContext('2d')!.putImageData(img, 0, 0);
  const side = Math.min(w, h);
  ctx.drawImage(off, (w - side) / 2, (h - side) / 2, side, side);
}
