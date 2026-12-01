// Tolerance analysis: perturb one surface (decenter / tilt / spacing / radius)
// and measure how the spot RMS degrades at on-axis and edge fields. Finds the
// perturbation at which the star breaks (RMS crosses a criterion).

import type { OpticalSystem, Surface, Vec3 } from './types';
import { cloneSystem } from './designs';
import { traceBatch } from './trace';
import { spotStats } from './analysis';

export type ToleranceParam = 'decenterX' | 'decenterY' | 'tiltX' | 'tiltY' | 'spacing' | 'radius';

export interface TolPoint {
  value: number;
  rmsAxis: number;
  rmsEdge: number;
  hitAxis: number;
  hitEdge: number;
}

export interface ToleranceSweep {
  param: ToleranceParam;
  role: string;
  unit: string;
  points: TolPoint[];
  /** Nominal (zero perturbation) RMS values. */
  nominalAxis: number;
  nominalEdge: number;
  /** Criterion RMS (mm) used for the "star broken" threshold. */
  criterion: number;
  /** Signed perturbation values where RMS crosses criterion (null if within range). */
  limitPositive: number | null;
  limitNegative: number | null;
}

function rotateAxis(axis: Vec3, globalAxis: Vec3, angleRad: number): Vec3 {
  // Rodrigues rotation of `axis` around unit globalAxis.
  const c = Math.cos(angleRad), s = Math.sin(angleRad);
  const [x, y, z] = axis;
  const [kx, ky, kz] = globalAxis;
  const dot = x * kx + y * ky + z * kz;
  const cx = ky * z - kz * y;
  const cy = kz * x - kx * z;
  const cz = kx * y - ky * x;
  return [
    x * c + cx * s + kx * dot * (1 - c),
    y * c + cy * s + ky * dot * (1 - c),
    z * c + cz * s + kz * dot * (1 - c),
  ];
}

function perturb(sys: OpticalSystem, role: string, param: ToleranceParam, value: number): OpticalSystem {
  const s = sys.surfaces.find((x) => x.role === role) ?? sys.surfaces[0]!;
  switch (param) {
    case 'decenterX':
      s.center = [s.center[0] + value, s.center[1], s.center[2]];
      break;
    case 'decenterY':
      s.center = [s.center[0], s.center[1] + value, s.center[2]];
      break;
    case 'spacing':
      // move along the system axis (axial spacing error)
      s.center = [
        s.center[0] + sys.sysAxis[0] * value,
        s.center[1] + sys.sysAxis[1] * value,
        s.center[2] + sys.sysAxis[2] * value,
      ];
      break;
    case 'tiltX':
      s.axis = rotateAxis(s.axis, [1, 0, 0], (value * Math.PI) / 180 / 60); // value in arcmin
      break;
    case 'tiltY':
      s.axis = rotateAxis(s.axis, [0, 1, 0], (value * Math.PI) / 180 / 60);
      break;
    case 'radius':
      s.R = s.R * (1 + value / 100); // value in %
      break;
  }
  return sys;
}

export const TOL_PARAM_META: Record<ToleranceParam, { label: string; unit: string; defaultRange: [number, number]; steps: number }> = {
  decenterX: { label: '偏心 X', unit: 'mm', defaultRange: [-2, 2], steps: 17 },
  decenterY: { label: '偏心 Y', unit: 'mm', defaultRange: [-2, 2], steps: 17 },
  tiltX: { label: '倾斜绕 X', unit: 'arcmin', defaultRange: [-12, 12], steps: 17 },
  tiltY: { label: '倾斜绕 Y', unit: 'arcmin', defaultRange: [-12, 12], steps: 17 },
  spacing: { label: '间距误差', unit: 'mm', defaultRange: [-3, 3], steps: 17 },
  radius: { label: '曲率半径误差', unit: '%', defaultRange: [-0.5, 0.5], steps: 17 },
};

export function toleranceSweep(
  base: OpticalSystem,
  role: string,
  param: ToleranceParam,
  range?: [number, number],
  opts: { rays?: number; edgeField?: { u: number; v: number }; criterionMm?: number } = {},
): ToleranceSweep {
  const meta = TOL_PARAM_META[param];
  const [lo, hi] = range ?? meta.defaultRange;
  const steps = meta.steps;
  const rays = opts.rays ?? 5000;
  const edge = opts.edgeField ?? base.fields[Math.min(2, base.fields.length - 1)]!;
  const efl = base.targetEFL;

  const evalAt = (value: number) => {
    const sys = cloneSystem(base);
    perturb(sys, role, param, value);
    const ra = traceBatch(sys, { count: rays, pattern: 'disk', seed: 51 });
    const re = traceBatch(sys, { count: rays, pattern: 'disk', seed: 52, fieldU: edge.u, fieldV: edge.v });
    const sa = spotStats(ra, efl);
    const se = spotStats(re, efl);
    return {
      rmsAxis: isFinite(sa.rms) ? sa.rms : 999,
      rmsEdge: isFinite(se.rms) ? se.rms : 999,
      hitAxis: sa.hitRate,
      hitEdge: se.hitRate,
    };
  };

  const zero = evalAt(0);
  // Misalignment (decenter/tilt/spacing) primarily degrades the ON-AXIS star;
  // use the on-axis centroid RMS against a practical "broken star" level.
  // The edge-field RMS is reported alongside for context.
  const criterion = opts.criterionMm ?? 0.05;

  const points: TolPoint[] = [];
  for (let i = 0; i < steps; i++) {
    const value = lo + ((hi - lo) * i) / (steps - 1);
    const e = evalAt(value);
    points.push({ value, ...e });
  }

  // Find every adjacent-pair crossing of the AXIS rms through the criterion and
  // interpolate the root; return the nearest root on each side of zero.
  const roots: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const y0 = p0.rmsAxis;
    const y1 = p1.rmsAxis;
    if ((y0 - criterion) * (y1 - criterion) <= 0 && y1 !== y0) {
      roots.push(p0.value + ((criterion - y0) / (y1 - y0)) * (p1.value - p0.value));
    }
  }
  const pos = roots.filter((r) => r >= 0).sort((a, b) => a - b);
  const neg = roots.filter((r) => r <= 0).sort((a, b) => b - a);
  const limitPositive: number | null = pos.length ? pos[0]! : null;
  const limitNegative: number | null = neg.length ? neg[0]! : null;

  return {
    param, role, unit: meta.unit, points,
    nominalAxis: zero.rmsAxis, nominalEdge: zero.rmsEdge,
    criterion,
    limitPositive,
    limitNegative,
  };
}

/** Live single-perturbation spot result for the tolerance page preview. */
export function toleranceSpot(
  base: OpticalSystem,
  role: string,
  param: ToleranceParam,
  value: number,
  field: { u: number; v: number },
  rays = 8000,
): { result: ReturnType<typeof traceBatch>; stats: ReturnType<typeof spotStats>; sys: OpticalSystem } {
  const sys = cloneSystem(base);
  perturb(sys, role, param, value);
  const result = traceBatch(sys, { count: rays, pattern: 'disk', seed: 61, fieldU: field.u, fieldV: field.v });
  return { result, stats: spotStats(result, base.targetEFL), sys };
}

export function surfaceLabel(sys: OpticalSystem, role: string): string {
  return sys.surfaces.find((s: Surface) => s.role === role)?.name ?? role;
}
