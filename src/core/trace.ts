// CPU ray tracer for the optical model. The intersection math mirrors
// src/gpu/raytrace.wgsl exactly (conic quadric + Newton asphere refinement).
// The batch kernel is allocation-free in the per-ray loop for the 1M-ray budget.

import type {
  BatchTraceOptions,
  BatchTraceResult,
  OpticalSystem,
  PathSegment,
  RayPathResult,
  Surface,
  Vec3,
} from './types';
import { RayStatus } from './types';
import {
  frameFromAxis,
  indexAt,
  normalLocal,
  surfaceSag,
  conicSag,
  conicSagDeriv,
  asphereSagDeriv,
  vec,
} from './math';
import { GLASS_MAP } from './materials';

export interface PSurf {
  id: string;
  name: string;
  kind: Surface['kind'];
  role: Surface['role'];
  cx: number; cy: number; cz: number;
  ax: number; ay: number; az: number;
  ux: number; uy: number; uz: number;
  vx: number; vy: number; vz: number;
  R: number; K: number;
  diam: number; obsc: number;
  asph: number[] | undefined;
  nBefore: number; nAfter: number;
}

export interface Engine {
  surfaces: PSurf[];
  wavelengthNm: number;
  sysAxis: Vec3;
  sysU: Vec3; sysV: Vec3;
  pupilCenter: Vec3;
  pupilRadius: number;
  pupilU: Vec3; pupilV: Vec3;
  detectorIdx: number;
  detCx: number; detCy: number; detCz: number;
  detUx: number; detUy: number; detUz: number;
  detVx: number; detVy: number; detVz: number;
}

export function createEngine(sys: OpticalSystem, wavelengthNm?: number): Engine {
  const wl = wavelengthNm ?? sys.wavelengthNm;
  const surfaces: PSurf[] = sys.surfaces.map((s) => {
    const f = frameFromAxis(s.axis);
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      role: s.role,
      cx: s.center[0], cy: s.center[1], cz: s.center[2],
      ax: f.a[0], ay: f.a[1], az: f.a[2],
      ux: f.u[0], uy: f.u[1], uz: f.u[2],
      vx: f.v[0], vy: f.v[1], vz: f.v[2],
      R: s.R, K: s.K,
      diam: s.diameter, obsc: s.obscuration,
      asph: s.asphere && s.asphere.length ? s.asphere.slice() : undefined,
      nBefore: s.glassBeforeId
        ? indexAt(s.glassBeforeId, wl, GLASS_MAP)
        : (s.nBefore ?? 1),
      nAfter: s.glassAfterId
        ? indexAt(s.glassAfterId, wl, GLASS_MAP)
        : (s.nAfter ?? 1),
    };
  });
  // Resolve glass ids through the surface's optional fields stored by designs
  // via nBefore/nAfter directly (designs set them). Keep indexAt import used
  // by callers that build surfaces dynamically.
  const detIdx = surfaces.findIndex((s) => s.kind === 'detector');
  const det = surfaces[detIdx]!;
  return {
    surfaces,
    wavelengthNm: wl,
    sysAxis: sys.sysAxis, sysU: sys.sysU, sysV: sys.sysV,
    pupilCenter: sys.pupilCenter,
    pupilRadius: sys.pupilRadius,
    pupilU: sys.pupilU, pupilV: sys.pupilV,
    detectorIdx: detIdx,
    detCx: det.cx, detCy: det.cy, detCz: det.cz,
    detUx: det.ux, detUy: det.uy, detUz: det.uz,
    detVx: det.vx, detVy: det.vy, detVz: det.vz,
  };
}

// (glass id resolution helper retained for dynamic surfaces)
export function resolveIndex(glassId: string | undefined, wl: number): number {
  return indexAt(glassId, wl, GLASS_MAP);
}

export interface Event {
  t: number;
  surf: number;
  block: boolean;
  px: number; py: number; pz: number; // global hit point
  nx: number; ny: number; nz: number; // global normal (local +axis side)
  lx: number; ly: number; lz: number;
  r: number;
}

/**
 * Find the nearest valid surface event along a segment in GLOBAL coords.
 * Writes into `ev` and returns true when an event exists.
 */
export function findEvent(
  e: Engine,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  tMin: number,
  excludeIdx: number,
  focusShift: number,
  ev: Event,
): boolean {
  let bestT = Infinity;
  let found = false;
  const surfs = e.surfaces;
  for (let i = 0; i < surfs.length; i++) {
    if (i === excludeIdx) continue;
    const s = surfs[i];
    let cx = s.cx, cy = s.cy, cz = s.cz;
    if (s.kind === 'detector' && focusShift !== 0) {
      cx += s.ax * focusShift; cy += s.ay * focusShift; cz += s.az * focusShift;
    }
    // ray origin/direction into surface local frame
    const rx = ox - cx, ry = oy - cy, rz = oz - cz;
    const lox = rx * s.ux + ry * s.uy + rz * s.uz;
    const loy = rx * s.vx + ry * s.vy + rz * s.vz;
    const loz = rx * s.ax + ry * s.ay + rz * s.az;
    const ldx = dx * s.ux + dy * s.uy + dz * s.uz;
    const ldy = dx * s.vx + dy * s.vy + dz * s.vz;
    const ldz = dx * s.ax + dy * s.ay + dz * s.az;

    const halfD = s.diam * 0.5;
    const halfO = s.obsc * 0.5;
    // Mirror back-face hit => blocked by mount / mirror back (obstruction).
    const block = s.kind === 'mirror' && ldz > 1e-6;

    // ---- allocation-free root evaluation (max 2 roots) ----
    let rt0 = 0;
    let rt1 = 0;
    let nRoots = 0;
    const K = s.K;
    if (!isFinite(s.R)) {
      if (Math.abs(ldz) > 1e-14) {
        const t = -loz / ldz;
        if (t > tMin) { rt0 = t; nRoots = 1; }
      }
    } else {
      const A = ldx * ldx + ldy * ldy + (1 + K) * ldz * ldz;
      const B = 2 * (lox * ldx + loy * ldy - s.R * ldz + (1 + K) * loz * ldz);
      const C = lox * lox + loy * loy - 2 * s.R * loz + (1 + K) * loz * loz;
      if (Math.abs(A) < 1e-14) {
        if (Math.abs(B) > 1e-14) {
          const t = -C / B;
          if (t > tMin) { rt0 = t; nRoots = 1; }
        }
      } else {
        const disc = B * B - 4 * A * C;
        if (disc >= -1e-9 * (1 + Math.abs(B * B))) {
          const sq = Math.sqrt(Math.max(0, disc));
          const ta = (-B - sq) / (2 * A);
          const tb = (-B + sq) / (2 * A);
          if (ta > tMin) { rt0 = ta; nRoots = 1; }
          if (tb > tMin && Math.abs(tb - ta) > 1e-9) {
            if (nRoots === 0) { rt0 = tb; nRoots = 1; }
            else { rt1 = tb; nRoots = 2; }
          }
        }
      }
    }

    for (let ri = 0; ri < nRoots; ri++) {
      let t = ri === 0 ? rt0 : rt1;
      // Newton refinement for asphere sag (scalar, no allocation)
      if (s.asph) {
        for (let iter = 0; iter < 6; iter++) {
          const hx = lox + t * ldx;
          const hy = loy + t * ldy;
          const zr = loz + t * ldz;
          const rr = Math.hypot(hx, hy);
          const zs = surfaceSag(s.R, K, s.asph, rr);
          const g = zr - zs;
          const drdt = rr > 1e-12 ? (hx * ldx + hy * ldy) / rr : 0;
          const zp =
            conicSagDeriv(s.R, K, rr, conicSag(s.R, K, rr)) + asphereSagDeriv(s.asph, rr);
          const dg = ldz - zp * drdt;
          if (Math.abs(dg) < 1e-14) break;
          const tn = t - g / dg;
          if (!isFinite(tn)) break;
          t = tn;
          if (Math.abs(g) < 1e-10) break;
        }
      }
      const hx = lox + t * ldx;
      const hy = loy + t * ldy;
      const hz = loz + t * ldz;
      const hr = Math.hypot(hx, hy);
      // Reject the other sheet of the quadric (e.g. the second hyperboloid
      // sheet whose vertex can sit near another element): the physical mirror
      // is the vertex cap described by the sag profile.
      if (isFinite(s.R) || s.asph) {
        const zBranch = surfaceSag(s.R, K, s.asph, hr);
        if (Math.abs(hz - zBranch) > 1e-2) continue;
      }
      if (hr > halfD + 1e-6) continue;
      if (hr < halfO - 1e-6) continue; // through central hole
      if (t >= bestT) continue;
      bestT = t;
      found = true;
      ev.t = t; ev.surf = i; ev.block = block;
      ev.lx = hx; ev.ly = hy; ev.lz = hz; ev.r = hr;
      // global hit point
      ev.px = cx + hx * s.ux + hy * s.vx + hz * s.ax;
      ev.py = cy + hx * s.uy + hy * s.vy + hz * s.ay;
      ev.pz = cz + hx * s.uz + hy * s.vz + hz * s.az;
      // global normal (local +z axis side)
      const nl = normalLocal(s.R, K, s.asph, hx, hy, hz, hr);
      ev.nx = nl[0] * s.ux + nl[1] * s.vx + nl[2] * s.ax;
      ev.ny = nl[0] * s.uy + nl[1] * s.vy + nl[2] * s.ay;
      ev.nz = nl[0] * s.uz + nl[1] * s.vz + nl[2] * s.az;
    }
  }
  return found;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Batch trace many pupil rays. Hot loop: no per-ray allocation except the
 * reusable Event scratch. Returns detector image coordinates + status.
 */
export function traceBatch(sys: OpticalSystem, opts: BatchTraceOptions): BatchTraceResult {
  const t0 = performanceNow();
  const e = createEngine(sys);
  const count = Math.max(1, opts.count | 0);
  const pattern = opts.pattern ?? 'disk';
  const fieldU = (opts.fieldU ?? 0) * Math.PI / 180;
  const fieldV = (opts.fieldV ?? 0) * Math.PI / 180;
  const focusShift = opts.focusShift ?? 0;
  const pupilScale = opts.pupilScale ?? 1;
  const maxBounces = opts.maxBounces ?? 12;

  const tanU = Math.tan(fieldU);
  const tanV = Math.tan(fieldV);
  // incoming direction from field angles
  let dx = e.sysAxis[0] + e.sysU[0] * tanU + e.sysV[0] * tanV;
  let dy = e.sysAxis[1] + e.sysU[1] * tanU + e.sysV[1] * tanV;
  let dz = e.sysAxis[2] + e.sysU[2] * tanU + e.sysV[2] * tanV;
  const dl = Math.hypot(dx, dy, dz) || 1;
  dx /= dl; dy /= dl; dz /= dl;
  const dirX0 = dx, dirY0 = dy, dirZ0 = dz;

  const px = new Float64Array(count);
  const py = new Float64Array(count);
  const pz = new Float64Array(count);
  const ix = new Float64Array(count);
  const iy = new Float64Array(count);
  const pu = new Float32Array(count);
  const pv = new Float32Array(count);
  const status = new Uint8Array(count);
  const bounces = new Uint8Array(count);

  const rnd = lcg(opts.seed ?? 12345);
  const gridN = opts.gridN ?? Math.ceil(Math.sqrt(count));
  const R = e.pupilRadius * pupilScale;
  const pcx = e.pupilCenter[0], pcy = e.pupilCenter[1], pcz = e.pupilCenter[2];
  const pux = e.pupilU[0], puy = e.pupilU[1], puz = e.pupilU[2];
  const pvx = e.pupilV[0], pvy = e.pupilV[1], pvz = e.pupilV[2];

  const ev: Event = { t: 0, surf: -1, block: false, px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 0, lx: 0, ly: 0, lz: 0, r: 0 };
  let hitCount = 0;

  for (let i = 0; i < count; i++) {
    let u: number, v: number;
    if (pattern === 'grid') {
      const gx = i % gridN;
      const gy = (i / gridN) | 0;
      u = gridN > 1 ? (gx / (gridN - 1)) * 2 - 1 : 0;
      v = gridN > 1 ? (gy / (gridN - 1)) * 2 - 1 : 0;
    } else {
      // uniform disk sampling (sqrt for area uniformity)
      const r1 = rnd();
      const r2 = rnd();
      const rr = Math.sqrt(r1);
      const phi = 2 * Math.PI * r2;
      u = rr * Math.cos(phi);
      v = rr * Math.sin(phi);
    }
    pu[i] = u; pv[i] = v;

    let ox = pcx + u * R * pux + v * R * pvx;
    let oy = pcy + u * R * puy + v * R * pvy;
    let oz = pcz + u * R * puz + v * R * pvz;
    let ddx = dirX0, ddy = dirY0, ddz = dirZ0;

    let st: number = RayStatus.ESCAPED;
    let bcount = 0;
    let exclude = -1;
    let detectorHit = false;
    let hpx = 0, hpy = 0, hpz = 0;

    for (let b = 0; b < maxBounces; b++) {
      const ok = findEvent(e, ox, oy, oz, ddx, ddy, ddz, 1e-4, exclude, focusShift, ev);
      if (!ok) break;
      bcount++;
      const surf = e.surfaces[ev.surf]!;
      if (surf.kind === 'detector') {
        detectorHit = true;
        hpx = ev.px; hpy = ev.py; hpz = ev.pz;
        st = RayStatus.DETECTOR;
        break;
      }
      if (ev.block) {
        st = RayStatus.BLOCKED;
        break;
      }
      if (surf.kind === 'mirror') {
        // reflect about normal (orientation invariant)
        const nd = ev.nx * ddx + ev.ny * ddy + ev.nz * ddz;
        ddx = ddx - 2 * nd * ev.nx;
        ddy = ddy - 2 * nd * ev.ny;
        ddz = ddz - 2 * nd * ev.nz;
        const dl2 = Math.hypot(ddx, ddy, ddz) || 1;
        ddx /= dl2; ddy /= dl2; ddz /= dl2;
      } else {
        // refractor: orient normal against incident ray
        let nx = ev.nx, ny = ev.ny, nz = ev.nz;
        if (nx * ddx + ny * ddy + nz * ddz > 0) { nx = -nx; ny = -ny; nz = -nz; }
        const cosi = -(nx * ddx + ny * ddy + nz * ddz);
        const eta = surf.nBefore / surf.nAfter;
        const sin2t = eta * eta * (1 - cosi * cosi);
        if (sin2t > 1) { st = RayStatus.TIR; break; }
        const cost = Math.sqrt(Math.max(0, 1 - sin2t));
        ddx = eta * ddx + (eta * cosi - cost) * nx;
        ddy = eta * ddy + (eta * cosi - cost) * ny;
        ddz = eta * ddz + (eta * cosi - cost) * nz;
        const dl2 = Math.hypot(ddx, ddy, ddz) || 1;
        ddx /= dl2; ddy /= dl2; ddz /= dl2;
      }
      ox = ev.px; oy = ev.py; oz = ev.pz;
      exclude = ev.surf;
    }

    status[i] = st;
    bounces[i] = bcount;
    if (st === RayStatus.DETECTOR) {
      hitCount++;
      px[i] = hpx; py[i] = hpy; pz[i] = hpz;
      const dcx = e.detCx + (focusShift ? e.surfaces[e.detectorIdx]!.ax * focusShift : 0);
      const dcy = e.detCy + (focusShift ? e.surfaces[e.detectorIdx]!.ay * focusShift : 0);
      const dcz = e.detCz + (focusShift ? e.surfaces[e.detectorIdx]!.az * focusShift : 0);
      ix[i] = (hpx - dcx) * e.detUx + (hpy - dcy) * e.detUy + (hpz - dcz) * e.detUz;
      iy[i] = (hpx - dcx) * e.detVx + (hpy - dcy) * e.detVy + (hpz - dcz) * e.detVz;
    } else {
      ix[i] = NaN; iy[i] = NaN;
    }
  }

  return {
    count, hitCount, px, py, pz, ix, iy, pu, pv, status, bounces,
    elapsedMs: performanceNow() - t0,
    backend: 'cpu',
  };
}

function performanceNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}

/** Trace a single ray and return the full segmented path (for the layout view). */
export function traceRayPath(
  sys: OpticalSystem,
  origin: Vec3,
  direction: Vec3,
  opts: { maxBounces?: number; focusShift?: number } = {},
): RayPathResult {
  const e = createEngine(sys);
  const maxBounces = opts.maxBounces ?? 16;
  const focusShift = opts.focusShift ?? 0;
  let ox = origin[0], oy = origin[1], oz = origin[2];
  let dx = direction[0], dy = direction[1], dz = direction[2];
  const dl = Math.hypot(dx, dy, dz) || 1;
  dx /= dl; dy /= dl; dz /= dl;

  const segments: PathSegment[] = [];
  const ev: Event = { t: 0, surf: -1, block: false, px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 0, lx: 0, ly: 0, lz: 0, r: 0 };
  let exclude = -1;
  let status: RayPathResult['status'] = RayStatus.ESCAPED;
  let detectorPoint: Vec3 | null = null;
  let image: Vec3 | null = null;
  let bounces = 0;
  let reason: string | undefined;
  let segStart: Vec3 = [ox, oy, oz];
  let segKind: PathSegment['kind'] = 'air';

  for (let b = 0; b < maxBounces; b++) {
    const ok = findEvent(e, ox, oy, oz, dx, dy, dz, 1e-4, exclude, focusShift, ev);
    if (!ok) {
      segments.push({ a: segStart, b: [ox + dx * 4000, oy + dy * 4000, oz + dz * 4000], endSurfaceId: null, kind: segKind });
      break;
    }
    bounces++;
    const surf = e.surfaces[ev.surf]!;
    const end: Vec3 = [ev.px, ev.py, ev.pz];
    segments.push({
      a: segStart,
      b: end,
      endSurfaceId: surf.id,
      kind: surf.kind === 'refractor' ? 'glass' : segKind,
    });

    if (surf.kind === 'detector') {
      status = RayStatus.DETECTOR;
      detectorPoint = end;
      const dcx = e.detCx + surf.ax * focusShift;
      const dcy = e.detCy + surf.ay * focusShift;
      const dcz = e.detCz + surf.az * focusShift;
      image = [
        (end[0] - dcx) * e.detUx + (end[1] - dcy) * e.detUy + (end[2] - dcz) * e.detUz,
        (end[0] - dcx) * e.detVx + (end[1] - dcy) * e.detVy + (end[2] - dcz) * e.detVz,
        0,
      ];
      break;
    }
    if (ev.block) {
      status = RayStatus.BLOCKED;
      reason = `ray blocked at ${surf.name} back/obstruction`;
      break;
    }
    if (surf.kind === 'mirror') {
      const nd = ev.nx * dx + ev.ny * dy + ev.nz * dz;
      dx = dx - 2 * nd * ev.nx;
      dy = dy - 2 * nd * ev.ny;
      dz = dz - 2 * nd * ev.nz;
      const l2 = Math.hypot(dx, dy, dz) || 1;
      dx /= l2; dy /= l2; dz /= l2;
      segKind = 'reflect';
    } else {
      let nx = ev.nx, ny = ev.ny, nz = ev.nz;
      if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
      const cosi = -(nx * dx + ny * dy + nz * dz);
      const eta = surf.nBefore / surf.nAfter;
      const sin2t = eta * eta * (1 - cosi * cosi);
      if (sin2t > 1) { status = RayStatus.TIR; reason = 'total internal reflection'; break; }
      const cost = Math.sqrt(Math.max(0, 1 - sin2t));
      dx = eta * dx + (eta * cosi - cost) * nx;
      dy = eta * dy + (eta * cosi - cost) * ny;
      dz = eta * dz + (eta * cosi - cost) * nz;
      const l2 = Math.hypot(dx, dy, dz) || 1;
      dx /= l2; dy /= l2; dz /= l2;
      segKind = 'glass';
    }
    ox = ev.px; oy = ev.py; oz = ev.pz;
    segStart = end;
    exclude = ev.surf;
  }

  return { segments, status, detectorPoint, image, bounces, reason };
}

/** Convenience: trace a fan of rays across the pupil for the layout diagram. */
export function traceLayoutFan(
  sys: OpticalSystem,
  fieldU: number,
  fieldV: number,
  pupilFractions: number[],
): RayPathResult[] {
  const fu = (fieldU * Math.PI) / 180;
  const fv = (fieldV * Math.PI) / 180;
  const dir = vec.norm([
    sys.sysAxis[0] + sys.sysU[0] * Math.tan(fu) + sys.sysV[0] * Math.tan(fv),
    sys.sysAxis[1] + sys.sysU[1] * Math.tan(fu) + sys.sysV[1] * Math.tan(fv),
    sys.sysAxis[2] + sys.sysU[2] * Math.tan(fu) + sys.sysV[2] * Math.tan(fv),
  ]);
  return pupilFractions.map((f) => {
    const origin: Vec3 = [
      sys.pupilCenter[0] + f * sys.pupilRadius * sys.pupilU[0],
      sys.pupilCenter[1] + f * sys.pupilRadius * sys.pupilU[1],
      sys.pupilCenter[2] + f * sys.pupilRadius * sys.pupilU[2],
    ];
    return traceRayPath(sys, origin, dir);
  });
}
