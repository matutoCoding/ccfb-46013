// Foucault knife-edge test simulation.
//
// Models a ground mirror as a spherical (or target-parabolic) surface with
// figure errors (radius error, zonal bump, turned-down edge, centre hill,
// astigmatism, polishing noise). For every grid point on the mirror we compute
// the local slope (ideal figure + error gradient); the reflected ray lands on
// the knife plane at distance L = ROC + delta from the vertex:
//   x_land = -x * delta / ROC + 2 * L * e_x
// The knife edge at position kx occludes one side; a soft sigmoid gives the
// shadow brightness. This reproduces the classic inside/outside-focus shadow
// inversion and the characteristic TDE / zonal / astig patterns.

export type FoucaultPreset =
  | 'sphere-perfect'
  | 'parabola'
  | 'tde'
  | 'zone'
  | 'center'
  | 'astig'
  | 'rough';

export interface FoucaultParams {
  diameter: number; // mm
  roc: number; // radius of curvature mm (2 * focal length)
  /** Knife-plane longitudinal offset from the centre of curvature (mm). */
  focusOffset: number;
  /** Knife edge position in the knife plane along x (mm). */
  knifeX: number;
  /** Knife softness (mm in landing coordinates). */
  softness: number;
  preset: FoucaultPreset;
  /** Overall figure-error amplitude scale (mm). */
  errorScale: number;
  /** Deterministic noise seed. */
  seed: number;
  /** Grid resolution (square). */
  resolution: number;
  /** Knife entering from +x side instead of -x. */
  knifeSide: 1 | -1;
}

export interface FoucaultResult {
  size: number;
  /** Grayscale brightness 0..1 row-major (mirror grid, +y up). */
  brightness: Float32Array;
  /** Landing x/y coordinates per grid point (mm), for diagnostics. */
  landX: Float32Array;
  landY: Float32Array;
  /** Fraction of mirror darkened. */
  darkFraction: number;
  /** Suggested knife range for the UI slider (mm). */
  knifeRange: number;
}

/** Deterministic smooth pseudo-noise from summed sinusoids (no Math.random). */
function makeNoise(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const terms: Array<{ fx: number; fy: number; ph: number; amp: number }> = [];
  for (let i = 0; i < 7; i++) {
    terms.push({
      fx: (rnd() - 0.5) * 0.09,
      fy: (rnd() - 0.5) * 0.09,
      ph: rnd() * Math.PI * 2,
      amp: (rnd() * 0.6 + 0.4) / 7,
    });
  }
  return (x: number, y: number) => {
    let v = 0;
    for (const t of terms) v += t.amp * Math.sin(t.fx * x + t.fy * y + t.ph);
    return v;
  };
}

/**
 * Figure height error e(x,y) in mm relative to the IDEAL SPHERE of radius roc,
 * plus its analytic-ish gradient via finite differences on the same function.
 */
function figureError(p: FoucaultParams, x: number, y: number, noise: (x: number, y: number) => number): number {
  const r = Math.hypot(x, y);
  const R = p.roc;
  const D = p.diameter;
  const rn = r / (D / 2); // 0 centre .. 1 edge
  const scale = p.errorScale;
  let e = 0;
  switch (p.preset) {
    case 'sphere-perfect':
      e = 0;
      break;
    case 'parabola': {
      // Difference between target parabola K=-1 (R) and the osculating sphere K=0:
      // sag_parab = r^2/(2R); sag_sphere = R - sqrt(R^2-r^2) ≈ r^2/(2R) + r^4/(8R^3)
      // Parabola is shallower than the sphere at the edge by r^4/(8 R^3)
      // (~1.6 µm for D=200, R=2000 — the classic figure being ground).
      e = -(r ** 4) / (8 * R ** 3) * scale;
      break;
    }
    case 'tde': {
      // Turned-down edge: smooth negative drop over outer 12% of radius.
      const t = Math.max(0, Math.min(1, (rn - 0.86) / 0.14));
      const smooth = t * t * (3 - 2 * t);
      e = -0.02 * scale * smooth;
      break;
    }
    case 'zone': {
      // Zonal bump around r ≈ 0.62 R_ap with a Gaussian ring.
      const r0 = 0.62 * (D / 2);
      const w = 0.09 * (D / 2);
      e = 0.012 * scale * Math.exp(-((r - r0) ** 2) / (2 * w * w));
      e += -0.006 * scale * Math.exp(-((r - 0.35 * (D / 2)) ** 2) / (2 * (0.12 * D / 2) ** 2));
      break;
    }
    case 'center': {
      // Centre hill (over-corrected centre).
      e = 0.015 * scale * Math.exp(-(r * r) / (2 * (0.18 * D / 2) ** 2));
      break;
    }
    case 'astig': {
      // Astigmatism: r^2 cos(2θ) height error.
      const theta = Math.atan2(y, x);
      e = 0.02 * scale * rn * rn * Math.cos(2 * theta);
      break;
    }
    case 'rough': {
      e = 0.004 * scale * noise(x, y);
      break;
    }
  }
  if (p.preset !== 'rough' && p.preset !== 'sphere-perfect') {
    e += 0.0008 * scale * noise(x, y); // slight polish texture
  }
  return e;
}

export function simulateFoucault(p: FoucaultParams): FoucaultResult {
  const N = p.resolution;
  const size = N;
  const brightness = new Float32Array(N * N);
  const landX = new Float32Array(N * N);
  const landY = new Float32Array(N * N);
  const noise = makeNoise(p.seed);
  const R = p.roc;
  const L = R + p.focusOffset;
  const halfD = p.diameter / 2;
  const step = p.diameter / (N - 1);
  const knifeRange = Math.max(6, Math.abs((p.focusOffset * halfD) / R) * 3 + 8);

  // finite-difference gradient of the error function (central differences)
  const eps = Math.max(step * 0.5, 0.2);
  let dark = 0;
  let counted = 0;

  for (let j = 0; j < N; j++) {
    const y = halfD - j * step; // row 0 = top (+y)
    for (let i = 0; i < N; i++) {
      const x = -halfD + i * step;
      const idx = j * N + i;
      const r = Math.hypot(x, y);
      if (r > halfD) { brightness[idx] = 0; landX[idx] = 0; landY[idx] = 0; continue; }
      counted++;

      // error gradient via central differences of the figure error vs the ideal sphere
      const exP = figureError(p, x + eps, y, noise);
      const exM = figureError(p, x - eps, y, noise);
      const eyP = figureError(p, x, y + eps, noise);
      const eyM = figureError(p, x, y - eps, noise);
      const ex = (exP - exM) / (2 * eps);
      const ey = (eyP - eyM) / (2 * eps);

      // Landing coordinates at the knife plane.
      // Ideal sphere cone converges at the CoC (distance ROC): at plane L=ROC+df
      // the ideal ray lands at -x*df/ROC. Figure slope error ex deflects the
      // reflected ray by ~2*ex, propagated over L.
      const landx = (-x * p.focusOffset) / R + 2 * L * ex;
      const landy = (-y * p.focusOffset) / R + 2 * L * ey;
      landX[idx] = landx;
      landY[idx] = landy;

      // knife occlusion with soft sigmoid. knifeSide=+1: blade from +x blocks landx > kx
      const s = p.softness;
      let b: number;
      if (p.knifeSide === 1) {
        // blade occupies landx > knifeX -> brightness rises for landx < knifeX
        b = 1 / (1 + Math.exp((landx - p.knifeX) / s));
      } else {
        // blade from -x blocks landx < knifeX
        b = 1 / (1 + Math.exp((p.knifeX - landx) / s));
      }
      // subtle photographic shading + grain
      const grain = 0.03 * (noise(x * 3.1, y * 3.1) * 0.5 + 0.5);
      b = Math.max(0, Math.min(1, b * (0.92 + 0.08 * (1 - r / halfD)) + grain * b * 0.4));
      brightness[idx] = b;
      if (b < 0.5) dark++;
    }
  }

  return {
    size: N, brightness, landX, landY,
    darkFraction: counted ? dark / counted : 0,
    knifeRange,
  };
}

/** Render a Foucault result into an ImageData (grayscale). */
export function foucaultToImageData(res: FoucaultResult): ImageData {
  const img = new ImageData(res.size, res.size);
  for (let i = 0; i < res.brightness.length; i++) {
    const v = Math.round(255 * Math.pow(res.brightness[i]!, 0.92));
    const o = i * 4;
    img.data[o] = v; img.data[o + 1] = v; img.data[o + 2] = Math.min(255, v + 6);
    img.data[o + 3] = 255;
  }
  return img;
}

/**
 * Compare a simulated Foucault image with an uploaded photo: resize both to
 * WxH grayscale, normalise contrast, return normalized cross-correlation 0..1
 * (and the resized photo for display).
 */
export async function compareFoucaultPhoto(
  photo: HTMLImageElement | HTMLCanvasElement | ImageBitmap,
  sim: FoucaultResult,
  W = 160,
): Promise<{ score: number; photoGray: Float32Array; simGray: Float32Array }> {
  const H = W;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(photo, 0, 0, W, H);
  const data = ctx.getImageData(0, 0, W, H).data;
  const photoGray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    photoGray[i] = (data[i * 4]! * 0.299 + data[i * 4 + 1]! * 0.587 + data[i * 4 + 2]! * 0.114) / 255;
  }
  // downsample sim brightness (size x size) to W x H (sim is square)
  const simGray = new Float32Array(W * H);
  const s = sim.size;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = Math.min(s - 1, Math.floor((x / W) * s));
      const sy = Math.min(s - 1, Math.floor((y / H) * s));
      simGray[y * W + x] = sim.brightness[sy * s + sx]!;
    }
  }
  // contrast normalise each
  const norm = (g: Float32Array) => {
    let mn = Infinity, mx = -Infinity;
    for (const v of g) { if (v < mn) mn = v; if (v > mx) mx = v; }
    const d = mx - mn || 1;
    for (let i = 0; i < g.length; i++) g[i] = (g[i]! - mn) / d;
    return g;
  };
  norm(photoGray); norm(simGray);
  // NCC
  let mp = 0, ms = 0;
  for (let i = 0; i < W * H; i++) { mp += photoGray[i]!; ms += simGray[i]!; }
  mp /= W * H; ms /= W * H;
  let num = 0, dp = 0, ds = 0;
  for (let i = 0; i < W * H; i++) {
    const a = photoGray[i]! - mp, b = simGray[i]! - ms;
    num += a * b; dp += a * a; ds += b * b;
  }
  const score = Math.max(0, num / (Math.sqrt(dp * ds) || 1));
  return { score, photoGray, simGray };
}
