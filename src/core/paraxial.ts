// Paraxial (first-order) focal-length engine.
//
// This is an independent first-order ray trace: rays are advanced to each
// surface's vertex tangent plane and interact with the paraxial normal
// (quadric gradient at the vertex), so it is the classical paraxial ray trace
// used to read off the effective focal length. It is deliberately separate from
// the exact conic ray tracer in trace.ts (which handles finite apertures and
// asphere terms) and from the closed-form analytic formulas in designs.ts.
// scripts/verify.ts asserts the three agree within 0.01%.

import type { OpticalSystem, Surface, Vec3 } from './types';
import { frameFromAxis, indexAt, normalLocal } from './math';
import { GLASS_MAP } from './materials';
import { analyticEFL } from './designs';

const THETA_DEG = 0.01; // small field angle for the EFL = y'/tan(theta) measurement

function sequenceRoles(config: OpticalSystem['config']): string[] {
  switch (config) {
    case 'newtonian':
      return ['primary', 'diagonal', 'image'];
    case 'cassegrain':
      return ['primary', 'secondary', 'image'];
    case 'sct':
      return ['correctorFront', 'correctorBack', 'primary', 'secondary', 'image'];
  }
}

function surfByRole(sys: OpticalSystem, role: string): Surface {
  const s = sys.surfaces.find((x) => x.role === role);
  if (!s) throw new Error(`paraxial: missing surface role '${role}' in ${sys.id}`);
  return s;
}

function nValues(s: Surface, wl: number): [number, number] {
  const nb = s.glassBeforeId
    ? indexAt(s.glassBeforeId, wl, GLASS_MAP)
    : (s.nBefore ?? 1);
  const na = s.glassAfterId
    ? indexAt(s.glassAfterId, wl, GLASS_MAP)
    : (s.nAfter ?? 1);
  return [nb, na];
}

/** Linearized paraxial trace for an incoming field tangent along basisVec. */
function runParaxial(sys: OpticalSystem, basisVec: Vec3, tanT: number): { ix: number; iy: number } {
  const roles = sequenceRoles(sys.config);
  const seq = roles.map((r) => surfByRole(sys, r));

  let D: Vec3 = [
    sys.sysAxis[0] + basisVec[0] * tanT,
    sys.sysAxis[1] + basisVec[1] * tanT,
    sys.sysAxis[2] + basisVec[2] * tanT,
  ];
  const dl = Math.hypot(D[0], D[1], D[2]) || 1;
  D = [D[0] / dl, D[1] / dl, D[2] / dl];

  let P: Vec3 = [seq[0]!.center[0], seq[0]!.center[1], seq[0]!.center[2]];
  let ix = 0;
  let iy = 0;

  for (let j = 0; j < seq.length; j++) {
    const s = seq[j]!;
    const fr = frameFromAxis(s.axis);
    const C = s.center;

    if (j > 0) {
      // Advance to the vertex tangent plane: (P - C) . a = 0
      const denom = D[0] * fr.a[0] + D[1] * fr.a[1] + D[2] * fr.a[2];
      if (Math.abs(denom) < 1e-14) throw new Error(`paraxial: ray parallel to surface ${s.id}`);
      const pc = [P[0] - C[0], P[1] - C[1], P[2] - C[2]];
      const t = -(pc[0] * fr.a[0] + pc[1] * fr.a[1] + pc[2] * fr.a[2]) / denom;
      P = [P[0] + D[0] * t, P[1] + D[1] * t, P[2] + D[2] * t];
    }

    const lx = (P[0] - C[0]) * fr.u[0] + (P[1] - C[1]) * fr.u[1] + (P[2] - C[2]) * fr.u[2];
    const ly = (P[0] - C[0]) * fr.v[0] + (P[1] - C[1]) * fr.v[1] + (P[2] - C[2]) * fr.v[2];
    const r = Math.hypot(lx, ly);

    if (s.kind === 'detector' || s.role === 'image') {
      ix = lx;
      iy = ly;
      break;
    }

    const nl = normalLocal(s.R, s.K, s.asphere, lx, ly, 0, r);
    let N: Vec3 = [
      nl[0] * fr.u[0] + nl[1] * fr.v[0] + nl[2] * fr.a[0],
      nl[0] * fr.u[1] + nl[1] * fr.v[1] + nl[2] * fr.a[1],
      nl[0] * fr.u[2] + nl[1] * fr.v[2] + nl[2] * fr.a[2],
    ];
    const nlLen = Math.hypot(N[0], N[1], N[2]) || 1;
    N = [N[0] / nlLen, N[1] / nlLen, N[2] / nlLen];

    if (s.kind === 'mirror') {
      const nd = N[0] * D[0] + N[1] * D[1] + N[2] * D[2];
      D = [D[0] - 2 * nd * N[0], D[1] - 2 * nd * N[1], D[2] - 2 * nd * N[2]];
    } else {
      const [nBefore, nAfter] = nValues(s, sys.wavelengthNm);
      let Nn = N;
      if (Nn[0] * D[0] + Nn[1] * D[1] + Nn[2] * D[2] > 0) Nn = [-Nn[0], -Nn[1], -Nn[2]];
      const cosi = -(Nn[0] * D[0] + Nn[1] * D[1] + Nn[2] * D[2]);
      const eta = nBefore / nAfter;
      const sin2t = eta * eta * (1 - cosi * cosi);
      if (sin2t > 1) throw new Error(`paraxial: TIR at ${s.id}`);
      const cost = Math.sqrt(Math.max(0, 1 - sin2t));
      D = [
        eta * D[0] + (eta * cosi - cost) * Nn[0],
        eta * D[1] + (eta * cosi - cost) * Nn[1],
        eta * D[2] + (eta * cosi - cost) * Nn[2],
      ];
    }
    const dl2 = Math.hypot(D[0], D[1], D[2]) || 1;
    D = [D[0] / dl2, D[1] / dl2, D[2] / dl2];
  }

  return { ix, iy };
}

export interface ParaxialFieldResult {
  thetaDeg: number;
  ix: number;
  iy: number;
  /** EFL magnitude inferred from image height / tan(theta). */
  efl: number;
}

/** Paraxial EFL from a small field along sysU or sysV. */
export function paraxialField(sys: OpticalSystem, basis: 'U' | 'V', thetaDeg = THETA_DEG): ParaxialFieldResult {
  const theta = (thetaDeg * Math.PI) / 180;
  const tanT = Math.tan(theta);
  const basisVec: Vec3 = basis === 'U' ? sys.sysU : sys.sysV;
  const { ix, iy } = runParaxial(sys, basisVec, tanT);
  return { thetaDeg, ix, iy, efl: Math.hypot(ix, iy) / tanT };
}

/** On-axis paraxial ray residual at the detector (should be ~0 if focused). */
export function paraxialOnAxisRadius(sys: OpticalSystem): number {
  const { ix, iy } = runParaxial(sys, sys.sysU, 0);
  return Math.hypot(ix, iy);
}

export interface ParaxialReport {
  sysId: string;
  eflU: number;
  eflV: number;
  efl: number;
  onAxisImageRadius: number;
  fieldU: ParaxialFieldResult;
  fieldV: ParaxialFieldResult;
  analytic: number;
  formula: string;
  detail: string;
  relError: number;
}

/** Full precision report: paraxial EFL vs closed-form analytic EFL. */
export function paraxialReport(sys: OpticalSystem): ParaxialReport {
  const fU = paraxialField(sys, 'U');
  const fV = paraxialField(sys, 'V');
  const efl = (fU.efl + fV.efl) / 2;
  const onAxis = paraxialOnAxisRadius(sys);
  const ana = analyticEFL(sys);
  const relError = Math.abs(efl - ana.efl) / ana.efl;
  return {
    sysId: sys.id,
    eflU: fU.efl,
    eflV: fV.efl,
    efl,
    onAxisImageRadius: onAxis,
    fieldU: fU,
    fieldV: fV,
    analytic: ana.efl,
    formula: ana.formula,
    detail: ana.detail,
    relError,
  };
}
