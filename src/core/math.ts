// Vector / conic-surface mathematics shared by the CPU tracer and documented
// to be structurally identical to the WGSL kernel in src/gpu/raytrace.wgsl.

export type Vec3 = [number, number, number];

export const vec = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
  norm: (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ],
};

/**
 * Build an orthonormal frame (u, v, a) with a = axis.
 * u x v = a (right handed). Deterministic reference switch.
 */
export function frameFromAxis(axis: Vec3): { u: Vec3; v: Vec3; a: Vec3 } {
  const a = vec.norm(axis);
  const ref: Vec3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  // u = normalize(a x ref)
  const u = vec.norm(vec.cross(a, ref));
  // v = a x u  => u x v = a
  const v = vec.cross(a, u);
  return { u, v, a };
}

/** Conic sag (mm) at radial distance r for signed radius R and conic K. */
export function conicSag(R: number, K: number, r: number): number {
  if (!isFinite(R)) return 0;
  const r2 = r * r;
  const disc = 1 - ((1 + K) * r2) / (R * R);
  const sq = Math.sqrt(Math.max(0, disc));
  return r2 / (R * (1 + sq));
}

/** Derivative d(sag)/dr of the base conic. */
export function conicSagDeriv(R: number, K: number, r: number, zConic: number): number {
  if (!isFinite(R)) return 0;
  // Differentiate r^2 - 2R z + (1+K) z^2 = 0  =>  z' = r / (R - (1+K) z)
  const denom = R - (1 + K) * zConic;
  if (Math.abs(denom) < 1e-12) return 0;
  return r / denom;
}

/** Extra even-asphere sag sum a4 r^4 + a6 r^6 + ... */
export function asphereSag(coeffs: number[] | undefined, r: number): number {
  if (!coeffs || coeffs.length === 0) return 0;
  let sum = 0;
  let rp = r * r * r * r; // r^4
  for (let i = 0; i < coeffs.length; i++) {
    sum += coeffs[i] * rp;
    rp *= r * r; // next power (+2)
  }
  return sum;
}

/** Derivative of the extra asphere terms. */
export function asphereSagDeriv(coeffs: number[] | undefined, r: number): number {
  if (!coeffs || coeffs.length === 0 || r === 0) return 0;
  let sum = 0;
  let power = 4;
  let rp = r ** 3; // r^(power-1)
  for (let i = 0; i < coeffs.length; i++) {
    sum += power * coeffs[i] * rp;
    power += 2;
    rp *= r * r;
  }
  return sum;
}

/** Full surface sag at radius r (base conic + asphere). */
export function surfaceSag(R: number, K: number, asph: number[] | undefined, r: number): number {
  return conicSag(R, K, r) + asphereSag(asph, r);
}

export interface LocalHit {
  t: number;
  x: number;
  y: number;
  z: number;
  r: number;
}

/**
 * Intersect ray (origin o, unit direction d, both in the SURFACE LOCAL frame)
 * with the conicoid + optional asphere. Returns ALL positive roots (sorted by
 * t), each Newton-refined for asphere terms. The caller applies the aperture
 * ring test and picks the nearest valid hit — a quadric can have two branches
 * (e.g. a hyperboloid's second sheet) and only the clear-aperture patch counts.
 */
export function intersectLocalAll(
  R: number,
  K: number,
  asph: number[] | undefined,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  tMin: number,
): LocalHit[] {
  const hasAsph = !!asph && asph.length > 0;
  const seeds: number[] = [];

  if (!isFinite(R)) {
    // base plane z = 0 (asphere may still be present)
    if (Math.abs(dz) > 1e-14) {
      const t = -oz / dz;
      if (t > tMin) seeds.push(t);
    }
  } else {
    // F(P(t)) = A t^2 + B t + C with
    //   r^2 - 2 R z + (1+K) z^2 = 0
    const A = dx * dx + dy * dy + (1 + K) * dz * dz;
    const B = 2 * (ox * dx + oy * dy - R * dz + (1 + K) * oz * dz);
    const C = ox * ox + oy * oy - 2 * R * oz + (1 + K) * oz * oz;
    if (Math.abs(A) < 1e-14) {
      if (Math.abs(B) > 1e-14) {
        const t = -C / B;
        if (t > tMin) seeds.push(t);
      }
    } else {
      const disc = B * B - 4 * A * C;
      if (disc >= -1e-9 * (1 + Math.abs(B * B))) {
        const sq = Math.sqrt(Math.max(0, disc));
        const ta = (-B - sq) / (2 * A);
        const tb = (-B + sq) / (2 * A);
        if (ta > tMin) seeds.push(ta);
        if (tb > tMin && Math.abs(tb - ta) > 1e-9) seeds.push(tb);
      }
    }
  }

  const hits: LocalHit[] = [];
  for (let t0 of seeds) {
    let t = t0;
    if (hasAsph) {
      // Newton refinement of z_ray(t) - sag(r(t))
      for (let iter = 0; iter < 6; iter++) {
        const x = ox + t * dx;
        const y = oy + t * dy;
        const zr = oz + t * dz;
        const r = Math.hypot(x, y);
        const zs = surfaceSag(R, K, asph, r);
        const g = zr - zs;
        const drdt = r > 1e-12 ? (x * dx + y * dy) / r : 0;
        const zsPrime = conicSagDeriv(R, K, r, conicSag(R, K, r)) + asphereSagDeriv(asph, r);
        const dg = dz - zsPrime * drdt;
        if (Math.abs(dg) < 1e-14) break;
        const tn = t - g / dg;
        if (!isFinite(tn)) break;
        t = tn;
        if (Math.abs(g) < 1e-10) break;
      }
    }
    const x = ox + t * dx;
    const y = oy + t * dy;
    const z = oz + t * dz;
    hits.push({ t, x, y, z, r: Math.hypot(x, y) });
  }
  hits.sort((a, b) => a.t - b.t);
  return hits;
}

/**
 * Local-frame surface normal at a hit point. The normal points toward the
 * local +z (axis) side. For a pure conic this is the quadric gradient; for an
 * asphere we use the sag derivative.
 */
export function normalLocal(
  R: number,
  K: number,
  asph: number[] | undefined,
  hx: number,
  hy: number,
  hz: number,
  r: number,
): [number, number, number] {
  const hasAsph = !!asph && asph.length > 0;
  if (!hasAsph) {
    if (!isFinite(R)) return [0, 0, 1];
    // gradient of r^2 - 2Rz + (1+K)z^2
    let nx = 2 * hx;
    let ny = 2 * hy;
    let nz = -2 * R + 2 * (1 + K) * hz;
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  }
  const zc = conicSag(R, K, r);
  const zp = conicSagDeriv(R, K, r, zc) + asphereSagDeriv(asph, r);
  if (r < 1e-12) return [0, 0, 1];
  const nx = (-zp * hx) / r;
  const ny = (-zp * hy) / r;
  const nz = 1;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/** Resolve refractive index of a glass id at wavelength (nm). */
export function indexAt(
  glassId: string | undefined,
  wavelengthNm: number,
  glasses: Map<string, { cauchy: [number, number, number]; nD: number }>,
): number {
  if (!glassId || glassId === 'air' || glassId === 'vacuum') return 1;
  const g = glasses.get(glassId);
  if (!g) return 1;
  const um = wavelengthNm / 1000;
  const [A, B, C] = g.cauchy;
  return A + B / (um * um) + C / (um ** 4);
}
