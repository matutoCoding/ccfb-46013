// Image-quality analysis: spot statistics + first-order Seidel/Zernike-style
// decomposition of transverse ray aberrations into defocus / astigmatism /
// coma / spherical components, plus field sweeps for the aberration charts.

import type { BatchTraceResult, OpticalSystem, FieldPoint } from './types';
import { traceBatch } from './trace';

export interface SpotStats {
  n: number;
  hitRate: number;
  centroidX: number;
  centroidY: number;
  /** RMS radius about the centroid (mm). */
  rms: number;
  /** Geometric (max) radius about the centroid (mm). */
  geo: number;
  /** RMS angular radius (arcsec) at the system EFL. */
  rmsArcsec: number;
  /** Encircled-energy radii (mm) at 50% / 80% / 90%. */
  ee50: number;
  ee80: number;
  ee90: number;
}

export function spotStats(res: BatchTraceResult, eflMm: number): SpotStats {
  let n = 0, sx = 0, sy = 0;
  for (let i = 0; i < res.count; i++) {
    if (res.status[i] !== 0) continue;
    n++;
    sx += res.ix[i]!;
    sy += res.iy[i]!;
  }
  const hitRate = res.count ? n / res.count : 0;
  if (n === 0) {
    return { n: 0, hitRate, centroidX: 0, centroidY: 0, rms: Infinity, geo: Infinity, rmsArcsec: Infinity, ee50: Infinity, ee80: Infinity, ee90: Infinity };
  }
  const cx = sx / n, cy = sy / n;
  const radii: number[] = new Array(n);
  let k = 0, s2 = 0, geo = 0;
  for (let i = 0; i < res.count; i++) {
    if (res.status[i] !== 0) continue;
    const d = Math.hypot(res.ix[i]! - cx, res.iy[i]! - cy);
    radii[k++] = d;
    s2 += d * d;
    if (d > geo) geo = d;
  }
  radii.sort((a, b) => a - b);
  const ee = (q: number) => radii[Math.min(n - 1, Math.floor(q * n))]!;
  const rms = Math.sqrt(s2 / n);
  return {
    n, hitRate, centroidX: cx, centroidY: cy, rms, geo,
    rmsArcsec: (rms / eflMm) * 206264.806,
    ee50: ee(0.5), ee80: ee(0.8), ee90: ee(0.9),
  };
}

/**
 * Least-squares fit of transverse ray aberrations (residuals about centroid)
 * to Seidel derivative bases in normalized pupil coords (u,v in [-1,1]).
 *
 * Bases are gradients of wavefront polynomials B:
 *   defocus   B0 = 0.5(u²+v²)            -> TRA (u, v)
 *   astig 1   B1 = 0.5(u²-v²)            -> TRA (u, -v)
 *   astig 2   B2 = u v                   -> TRA (v, u)
 *   coma x    B3 = 0.5 u (u²+v²)         -> TRA (1.5u²+0.5v², u v)
 *   coma y    B4 = 0.5 v (u²+v²)         -> TRA (u v, 0.5u²+1.5v²)
 *   spherical B5 = 0.25 (u²+v²)²         -> TRA (u r², v r²)
 * Coefficients are in mm of transverse aberration (unit pupil).
 */
export interface SeidelFit {
  defocus: number;
  astigX: number;
  astigY: number;
  astigMag: number;
  comaX: number;
  comaY: number;
  comaMag: number;
  spherical: number;
  /** RMS residual of the fit (mm) — how well the Seidel model explains the spot. */
  residualRms: number;
}

const NB = 6;

export function fitSeidel(res: BatchTraceResult): SeidelFit {
  // Accumulate normal equations A^T A (6x6) and A^T b for x and y together:
  // each ray contributes two observations (dx, dy) with basis vectors.
  const ata = new Float64Array(NB * NB);
  const atb = new Float64Array(NB * 2); // columns: x-obs, y-obs
  let n = 0;
  let sx = 0, sy = 0;
  for (let i = 0; i < res.count; i++) if (res.status[i] === 0) { sx += res.ix[i]!; sy += res.iy[i]!; n++; }
  if (n < NB * 4) return zeroFit();
  const cx = sx / n, cy = sy / n;

  const basis = (u: number, v: number): Array<[number, number]> => {
    const r2 = u * u + v * v;
    return [
      [u, v],                                   // 0 defocus
      [u, -v],                                  // 1 astig x
      [v, u],                                   // 2 astig y
      [1.5 * u * u + 0.5 * v * v, u * v],      // 3 coma x
      [u * v, 0.5 * u * u + 1.5 * v * v],      // 4 coma y
      [u * r2, v * r2],                         // 5 spherical
    ];
  };

  for (let i = 0; i < res.count; i++) {
    if (res.status[i] !== 0) continue;
    const u = res.pu[i]!, v = res.pv[i]!;
    const dx = res.ix[i]! - cx, dy = res.iy[i]! - cy;
    const b = basis(u, v);
    for (let k = 0; k < NB; k++) {
      const [bx, by] = b[k]!;
      for (let l = 0; l < NB; l++) {
        const [bxl, byl] = b[l]!;
        ata[k * NB + l] += bx * bxl + by * byl;
      }
      atb[k * 2] += bx * dx + by * dy;
      atb[k * 2 + 1] += bx * dy + by * dy;
    }
  }

  const coefX = solve6(ata, atb, 0);
  const coefY = solve6(ata, atb, 1);
  if (!coefX || !coefY) return zeroFit();

  // residual
  let rr = 0;
  for (let i = 0; i < res.count; i++) {
    if (res.status[i] !== 0) continue;
    const u = res.pu[i]!, v = res.pv[i]!;
    const dx = res.ix[i]! - cx, dy = res.iy[i]! - cy;
    const b = basis(u, v);
    let px = 0, py = 0;
    for (let k = 0; k < NB; k++) { px += coefX[k]! * b[k]![0]!; py += coefY[k]! * b[k]![1]!; }
    rr += (dx - px) ** 2 + (dy - py) ** 2;
  }
  const residualRms = Math.sqrt(rr / n);

  return {
    defocus: coefX[0]! + coefY[0]! * 0, // defocus basis is identical in x/y structure; use x coeff
    astigX: coefX[1]!,
    astigY: coefY[2]!,
    astigMag: Math.hypot(coefX[1]!, coefY[2]!),
    comaX: coefX[3]!,
    comaY: coefY[4]!,
    comaMag: Math.hypot(coefX[3]!, coefY[4]!),
    spherical: coefX[5]!,
    residualRms,
  };
}

function zeroFit(): SeidelFit {
  return { defocus: 0, astigX: 0, astigY: 0, astigMag: 0, comaX: 0, comaY: 0, comaMag: 0, spherical: 0, residualRms: Infinity };
}

/** Solve A c = b for one of the two observation columns (b stored interleaved). */
function solve6(ata: Float64Array, atb: Float64Array, col: number): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < NB; i++) {
    A.push(Array.from(ata.subarray(i * NB, i * NB + NB)));
    b.push(atb[i * 2 + col]!);
  }
  // Gaussian elimination with partial pivoting
  for (let i = 0; i < NB; i++) {
    let piv = i;
    for (let r = i + 1; r < NB; r++) if (Math.abs(A[r]![i]!) > Math.abs(A[piv]![i]!)) piv = r;
    [A[i], A[piv]] = [A[piv], A[i]];
    [b[i], b[piv]] = [b[piv]!, b[i]!];
    const pv = A[i]![i]!;
    if (Math.abs(pv) < 1e-14) return null;
    for (let r = i + 1; r < NB; r++) {
      const f = A[r]![i]! / pv;
      for (let c = i; c < NB; c++) A[r]![c] -= f * A[i]![c]!;
      b[r] -= f * b[i]!;
    }
  }
  const c = new Array(NB).fill(0);
  for (let i = NB - 1; i >= 0; i--) {
    let s = b[i]!;
    for (let j = i + 1; j < NB; j++) s -= A[i]![j]! * c[j]!;
    c[i] = s / A[i]![i]!;
  }
  return c;
}

export interface FieldAnalysis {
  field: FieldPoint;
  angleMag: number;
  stats: SpotStats;
  seidel: SeidelFit;
  /** Equivalent best-focus shift from the defocus TRA coefficient (mm). */
  focusShift: number;
  /** Estimated tangential/sagittal focus separation (mm) from astigmatism. */
  tsSeparation: number;
}

export interface AberrationCurves {
  fields: FieldAnalysis[];
  /** Sweep points along one azimuth for smooth charts. */
  sweep: Array<{
    angleDeg: number;
    comaMm: number;
    astigMm: number;
    defocusMm: number;
    sphMm: number;
    rmsMm: number;
    focusShift: number;
    tsSep: number;
  }>;
  efl: number;
  pupilRadius: number;
}

/**
 * Full aberration analysis for the preset fields plus a smooth field sweep
 * along sysU (the design's primary field azimuth).
 */
export function analyzeAberrations(
  sys: OpticalSystem,
  opts: { raysPerField?: number; sweepPoints?: number; sweepMaxDeg?: number; seed?: number } = {},
): AberrationCurves {
  const rays = opts.raysPerField ?? 12000;
  const sweepPoints = opts.sweepPoints ?? 9;
  const sweepMax = opts.sweepMaxDeg ?? Math.max(...sys.fields.map((f) => Math.hypot(f.u, f.v)), 0.5);
  const seed = opts.seed ?? 21;
  const efl = sys.targetEFL;
  const Rp = sys.pupilRadius;

  const analyzeOne = (fu: number, fv: number, field: FieldPoint): FieldAnalysis => {
    const res = traceBatch(sys, { count: rays, pattern: 'disk', seed, fieldU: fu, fieldV: fv });
    const stats = spotStats(res, efl);
    const seidel = fitSeidel(res);
    // cDef multiplies basis (u,v): epsilon = cDef*(u,v) = cDef/Rp * rho
    // defocus delta gives epsilon = delta * rho / F  -> delta = cDef * F / Rp
    const focusShift = (seidel.defocus * efl) / Rp;
    const tsSeparation = (2 * seidel.astigMag * efl) / Rp;
    return { field, angleMag: Math.hypot(fu, fv), stats, seidel, focusShift, tsSeparation };
  };

  const fields = sys.fields.map((f) => analyzeOne(f.u, f.v, f));

  const sweep: AberrationCurves['sweep'] = [];
  for (let i = 0; i < sweepPoints; i++) {
    const a = (sweepMax * i) / (sweepPoints - 1);
    const fa = analyzeOne(a, 0, { u: a, v: 0, label: `${a.toFixed(2)}°` });
    sweep.push({
      angleDeg: a,
      comaMm: fa.seidel.comaMag,
      astigMm: fa.seidel.astigMag,
      defocusMm: fa.seidel.defocus,
      sphMm: fa.seidel.spherical,
      rmsMm: fa.stats.rms === Infinity ? NaN : fa.stats.rms,
      focusShift: fa.focusShift,
      tsSep: fa.tsSeparation,
    });
  }

  return { fields, sweep, efl, pupilRadius: Rp };
}

/** Ray fan data (tangential + sagittal) for the classic fan plot at a field. */
export interface RayFan {
  pupil: number[]; // -1..1
  error: number[]; // image-plane error along the sampled direction (mm)
}
export function rayFans(sys: OpticalSystem, fieldU: number, fieldV: number, n = 41): { tan: RayFan; sag: RayFan } {
  // Tangential fan: pupil along the field azimuth in the PUPIL frame.
  const mag = Math.hypot(fieldU, fieldV) || 1;
  const fu = fieldU / mag, fv = fieldV / mag; // pupil/field azimuth unit in (sysU,sysV)
  const tanPupil: number[] = [], tanErr: number[] = [];
  const sagPupil: number[] = [], sagErr: number[] = [];
  // Use grid pattern? We need structured fans; trace batches with custom origins
  // via traceRayPath for accuracy of single rays.
  const theta = Math.atan(Math.hypot(Math.tan(fieldU * Math.PI / 180), Math.tan(fieldV * Math.PI / 180)));
  const dir = [
    sys.sysAxis[0] + sys.sysU[0] * Math.tan(fieldU * Math.PI / 180) + sys.sysV[0] * Math.tan(fieldV * Math.PI / 180),
    sys.sysAxis[1] + sys.sysU[1] * Math.tan(fieldU * Math.PI / 180) + sys.sysV[1] * Math.tan(fieldV * Math.PI / 180),
    sys.sysAxis[2] + sys.sysU[2] * Math.tan(fieldU * Math.PI / 180) + sys.sysV[2] * Math.tan(fieldV * Math.PI / 180),
  ] as [number, number, number];
  const dl = Math.hypot(...dir); dir[0] /= dl; dir[1] /= dl; dir[2] /= dl;
  void theta;

  for (let i = 0; i < n; i++) {
    const p = -1 + (2 * i) / (n - 1);
    // tangential: pupil coordinate along field azimuth (fu,fv)
    const ot: [number, number, number] = [
      sys.pupilCenter[0] + p * sys.pupilRadius * (fu * sys.pupilU[0] + fv * sys.pupilV[0]),
      sys.pupilCenter[1] + p * sys.pupilRadius * (fu * sys.pupilU[1] + fv * sys.pupilV[1]),
      sys.pupilCenter[2] + p * sys.pupilRadius * (fu * sys.pupilU[2] + fv * sys.pupilV[2]),
    ];
    // sagittal: perpendicular azimuth (-fv, fu)
    const os: [number, number, number] = [
      sys.pupilCenter[0] + p * sys.pupilRadius * (-fv * sys.pupilU[0] + fu * sys.pupilV[0]),
      sys.pupilCenter[1] + p * sys.pupilRadius * (-fv * sys.pupilU[1] + fu * sys.pupilV[1]),
      sys.pupilCenter[2] + p * sys.pupilRadius * (-fv * sys.pupilU[2] + fu * sys.pupilV[2]),
    ];
    const rt = traceRayPathLocal(sys, ot, dir);
    const rs = traceRayPathLocal(sys, os, dir);
    tanPupil.push(p); sagPupil.push(p);
    // image-plane residual components in detector coords; project onto field image direction
    if (rt.image) tanErr.push(rt.image[0] ?? 0);
    else tanErr.push(NaN);
    if (rs.image) sagErr.push(rs.image[1] ?? 0);
    else sagErr.push(NaN);
  }
  return { tan: { pupil: tanPupil, error: tanErr }, sag: { pupil: sagPupil, error: sagErr } };
}

// Local import to avoid a cycle at module-eval time (trace imports types only).
import { traceRayPath } from './trace';
function traceRayPathLocal(sys: OpticalSystem, o: [number, number, number], d: [number, number, number]) {
  return traceRayPath(sys, o, d);
}
