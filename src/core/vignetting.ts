// Vignetting analysis: combines (a) full ray tracing survival through the
// obstruction surfaces (secondary / diagonal back-face blockage, primary hole,
// detector clipping) with (b) an explicit tube-wall cylinder clip on the inbound
// beam, and produces the illumination-vs-field curve plus a breakdown.

import type { OpticalSystem } from './types';
import { traceBatch } from './trace';

export interface VignettePoint {
  fieldDeg: number;
  /** Fraction of launched pupil rays reaching the detector and missing the tube wall. */
  transmission: number;
  /** Fraction blocked by secondary/diagonal/obstruction faces. */
  obstruction: number;
  /** Fraction clipped by the tube wall. */
  tube: number;
  /** Fraction lost to escape / detector miss / other. */
  escaped: number;
  /** Raw detector-hit fraction from the tracer. */
  traceHit: number;
}

export interface VignetteReport {
  points: VignettePoint[];
  /** On-axis transmission (should equal ~open area ratio). */
  onAxis: number;
  /** Field angle where transmission drops to 90% / 50%. */
  f90: number | null;
  f50: number | null;
  obstructionRatio: number;
  tubeRadius: number;
  apertureRadius: number;
  summary: string;
}

/** Ray vs finite cylinder (axis through axisPoint, unit axis a). Returns nearest positive wall t in axial range. */
function tubeWallHit(
  o: [number, number, number],
  d: [number, number, number],
  axisPoint: [number, number, number],
  a: [number, number, number],
  radius: number,
  hMin: number,
  hMax: number,
): number | null {
  const wx = o[0] - axisPoint[0], wy = o[1] - axisPoint[1], wz = o[2] - axisPoint[2];
  const wDotA = wx * a[0] + wy * a[1] + wz * a[2];
  const wpx = wx - wDotA * a[0], wpy = wy - wDotA * a[1], wpz = wz - wDotA * a[2];
  const dDotA = d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
  const dpx = d[0] - dDotA * a[0], dpy = d[1] - dDotA * a[1], dpz = d[2] - dDotA * a[2];
  const A = dpx * dpx + dpy * dpy + dpz * dpz;
  if (A < 1e-12) return null;
  const B = 2 * (wpx * dpx + wpy * dpy + wpz * dpz);
  const C = wpx * wpx + wpy * wpy + wpz * wpz - radius * radius;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  for (const t of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
    if (t <= 1e-6) continue;
    const h = (o[0] + d[0] * t - axisPoint[0]) * a[0] +
              (o[1] + d[1] * t - axisPoint[1]) * a[1] +
              (o[2] + d[2] * t - axisPoint[2]) * a[2];
    if (h >= hMin && h <= hMax) return t;
  }
  return null;
}

export function vignettingCurve(
  sys: OpticalSystem,
  opts: { maxFieldDeg?: number; points?: number; raysPerPoint?: number; seed?: number } = {},
): VignetteReport {
  const maxField = opts.maxFieldDeg ?? Math.max(1.0, ...sys.fields.map((f) => Math.hypot(f.u, f.v) + 0.3));
  const nPts = opts.points ?? 13;
  const rays = opts.raysPerPoint ?? 8000;
  const seed = opts.seed ?? 31;

  const primary = sys.surfaces.find((s) => s.role === 'primary')!;
  const axisPoint: [number, number, number] = [primary.center[0], primary.center[1], primary.center[2]];
  const a = sys.sysAxis;
  const tubeR = sys.tube.innerDiameter / 2;
  const hMin = -sys.tube.length - 5;
  const hMax = 8;
  const pupilR = sys.pupilRadius;

  const occluder = sys.surfaces.find((s) => s.role === 'secondary') ?? sys.surfaces.find((s) => s.role === 'diagonal');
  const obstructionRatio = occluder ? Math.min(0.7, occluder.diameter / (2 * pupilR)) : 0;

  const points: VignettePoint[] = [];
  for (let pi = 0; pi < nPts; pi++) {
    const field = (maxField * pi) / (nPts - 1);
    const res = traceBatch(sys, { count: rays, pattern: 'disk', seed, fieldU: field, fieldV: 0 });
    const tanU = Math.tan((field * Math.PI) / 180);
    let det = 0, obs = 0, esc = 0, tube = 0, both = 0;
    for (let i = 0; i < rays; i++) {
      const st = res.status[i]!;
      if (st === 0) det++;
      else if (st === 1) obs++;
      else esc++;

      // reconstruct inbound ray for the tube-wall test
      const u = res.pu[i]!, v = res.pv[i]!;
      const o: [number, number, number] = [
        sys.pupilCenter[0] + u * pupilR * sys.pupilU[0] + v * pupilR * sys.pupilV[0],
        sys.pupilCenter[1] + u * pupilR * sys.pupilU[1] + v * pupilR * sys.pupilV[1],
        sys.pupilCenter[2] + u * pupilR * sys.pupilU[2] + v * pupilR * sys.pupilV[2],
      ];
      let dx = sys.sysAxis[0] + sys.sysU[0] * tanU;
      let dy = sys.sysAxis[1] + sys.sysU[1] * tanU;
      let dz = sys.sysAxis[2] + sys.sysU[2] * tanU;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const d: [number, number, number] = [dx / dl, dy / dl, dz / dl];
      // distance to primary tangent plane
      const pc = [o[0] - axisPoint[0], o[1] - axisPoint[1], o[2] - axisPoint[2]];
      const dDotA = d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
      const tPrimary = dDotA > 1e-9 ? -((pc[0] * a[0] + pc[1] * a[1] + pc[2] * a[2]) / dDotA) : Infinity;
      const tWall = tubeWallHit(o, d, axisPoint, a, tubeR, hMin, hMax);
      const clipped = tWall !== null && tWall < tPrimary;
      if (clipped) tube++;
      if (st === 0 && !clipped) both++;
    }
    points.push({
      fieldDeg: field,
      transmission: both / rays,
      obstruction: obs / rays,
      tube: tube / rays,
      escaped: esc / rays,
      traceHit: det / rays,
    });
  }

  const transmissionAt = (q: number): number | null => {
    for (let i = 1; i < points.length; i++) {
      if (points[i - 1]!.transmission >= q && points[i]!.transmission <= q) {
        const t0 = points[i - 1]!; const t1 = points[i]!;
        const frac = (t0.transmission - q) / (t0.transmission - t1.transmission || 1);
        return t0.fieldDeg + frac * (t1.fieldDeg - t0.fieldDeg);
      }
    }
    return null;
  };

  const onAxis = points[0]!.transmission;
  const f90 = transmissionAt(0.9);
  const f50 = transmissionAt(0.5);
  const summary =
    `轴上透过率 ${(onAxis * 100).toFixed(1)}%（中心遮挡面积比约 ${(obstructionRatio ** 2 * 100).toFixed(1)}%）；` +
    `镜筒内径 Φ${sys.tube.innerDiameter} mm，主镜口径 Φ${sys.pupilRadius * 2} mm。` +
    (f90 !== null ? `90% 渐晕视场约 ${f90.toFixed(2)}°；` : '分析视场内无 10% 渐晕；') +
    (f50 !== null ? `50% 视场约 ${f50.toFixed(2)}°。` : '');

  return { points, onAxis, f90, f50, obstructionRatio, tubeRadius: tubeR, apertureRadius: pupilR, summary };
}
