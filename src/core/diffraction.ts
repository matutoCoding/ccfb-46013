// Diffraction star simulation: Fraunhofer PSF via 2D FFT of the exit-pupil
// field. Pupil mask includes the central obstruction and spider vanes; the
// phase is built from the Seidel fit (or explicit wavefront coefficients) plus
// a through-focus defocus term.

import type { OpticalSystem } from './types';
import type { SeidelFit } from './analysis';

export interface PupilMaskOptions {
  /** FFT grid size (power of two), e.g. 512 or 1024. */
  n?: number;
  /** Pupil sampling grid embedded (zero-padded) into the FFT grid; smaller P
   *  oversamples the PSF (more pixels per Airy radius). Default 256. */
  pupilN?: number;
  /** Central obstruction ratio (diameter / pupil diameter), 0..<1. */
  obstructionRatio?: number;
  /** Spider vane count. */
  vanes?: number;
  /** Vane width as fraction of pupil radius (normalized half-width scale). */
  vaneWidth?: number;
}

export interface WavefrontPhase {
  /** Wavelength in mm. */
  lambdaMm: number;
  /** EFL in mm (for TRA->wavefront scaling). */
  eflMm: number;
  /** Pupil radius in mm. */
  pupilRadiusMm: number;
  /** Seidel TRA fit coefficients (mm), from fitSeidel. */
  seidel?: SeidelFit | null;
  /** Extra defocus in mm of detector shift (through-focus). */
  focusShiftMm?: number;
  /** Explicit extra wavefront coefficients in waves (optional overrides). */
  extraWaves?: { defocus?: number; astig?: number; coma?: number; spherical?: number };
}

export interface PsfResult {
  n: number;
  /** PSF intensity, n*n row-major, normalized to peak 1. */
  psf: Float32Array;
  /** Pupil amplitude mask used. */
  mask: Float32Array;
  /** Phase in radians at each grid point. */
  phase: Float32Array;
  /** Peak intensity before normalization. */
  peak: number;
  /** Strehl ratio estimate (peak / ideal Airy peak computed with same mask). */
  strehl: number;
  /** FWHM in pixels (x/y average). */
  fwhmPx: number;
  /** Encircled energy radii in pixels (50/80/90). */
  eePx: [number, number, number];
  /** Arcsec per pixel at the focal plane. */
  arcsecPerPixel: number;
  /** Airy radius in pixels (1.22 lambda F / D mapped to grid). */
  airyRadiusPx: number;
}

/** Effective central obstruction ratio from the system's secondary/diagonal. */
export function obstructionRatio(sys: OpticalSystem): number {
  const occluder =
    sys.surfaces.find((s) => s.role === 'secondary') ??
    sys.surfaces.find((s) => s.role === 'diagonal');
  if (!occluder) return 0;
  const pupilD = 2 * sys.pupilRadius;
  let ratio = occluder.diameter / pupilD;
  if (occluder.role === 'diagonal') {
    // Tilted 45° disk: projected area-equivalent ratio along sysAxis.
    const cosTilt = Math.abs(
      occluder.axis[0] * sys.sysAxis[0] +
        occluder.axis[1] * sys.sysAxis[1] +
        occluder.axis[2] * sys.sysAxis[2],
    );
    ratio *= Math.sqrt(Math.max(0.2, cosTilt));
  }
  return Math.min(0.7, ratio);
}

function buildMask(n: number, opt: { obstructionRatio: number; vanes: number; vaneWidth: number }): Float32Array {
  const mask = new Float32Array(n * n);
  const c = (n - 1) / 2;
  const rOuter = n / 2 - 1; // grid radius mapping u=1 -> ~n/2
  const rInner = rOuter * opt.obstructionRatio;
  const vw = Math.max(0.6, opt.vaneWidth * rOuter); // vane half width in px
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = x - c, dy = y - c;
      const r = Math.hypot(dx, dy);
      let m = r <= rOuter ? 1 : 0;
      if (m && r < rInner) m = 0;
      if (m && opt.vanes > 0 && opt.vaneWidth > 0) {
        // vanes along axes (and diagonal for 2? keep cardinal + diagonals for 4)
        const alongX = Math.abs(dy) < vw; // horizontal vane (runs along x)
        const alongY = Math.abs(dx) < vw;
        const alongD1 = opt.vanes === 4 && Math.abs(dx - dy) < vw * 1.4;
        const alongD2 = opt.vanes === 4 && Math.abs(dx + dy) < vw * 1.4;
        if (alongX || alongY || alongD1 || alongD2) m = 0;
      }
      mask[y * n + x] = m;
    }
  }
  return mask;
}

/** Build the pupil phase (radians) from Seidel TRA coefficients + focus shift. */
export function buildPhase(n: number, wp: WavefrontPhase): Float32Array {
  const phase = new Float32Array(n * n);
  const c = (n - 1) / 2;
  const rOuter = n / 2 - 1;
  const lam = wp.lambdaMm;
  const F = wp.eflMm;
  const Rp = wp.pupilRadiusMm;
  const k = (2 * Math.PI) / lam;

  // Convert fitted TRA coefficients c_j (mm) to wavefront coefficients w_j (mm)
  // via c_j = -(F/Rp) w_j for the B polynomials in analysis.fitSeidel.
  const s = wp.seidel;
  // phase coefficients multiplying the same B polynomials:
  // phi = k * W_norm = k * w_j B_j,  w_j = -c_j Rp / F
  const scale = (-Rp / F) * k; // radians per (mm TRA coeff)
  const extra = wp.extraWaves ?? {};
  const extraPhase = (waves: number | undefined, B: (u: number, v: number) => number) => {
    if (!waves) return () => 0;
    const amp = 2 * Math.PI * waves;
    return (u: number, v: number) => amp * B(u, v);
  };
  const eDef = extraPhase(extra.defocus, (u, v) => 0.5 * (u * u + v * v));
  const eAst = extraPhase(extra.astig, (u, v) => 0.5 * (u * u - v * v));
  const eComa = extraPhase(extra.coma, (u, v) => 0.5 * u * (u * u + v * v));
  const eSph = extraPhase(extra.spherical, (u, v) => 0.25 * (u * u + v * v) ** 2);

  const dFocus = wp.focusShiftMm ?? 0;
  // through-focus defocus OPD: W = dF * rho^2 / (2 F^2); normalized u=rho/Rp
  const focusPhaseCoef = (k * dFocus * Rp * Rp) / (2 * F * F); // multiplies (u^2+v^2)

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = (x - c) / rOuter;
      const v = (y - c) / rOuter;
      const r2 = u * u + v * v;
      let phi = focusPhaseCoef * r2;
      if (s) {
        // defocus basis B0 = 0.5 r2 with TRA coeff s.defocus (x-fit convention)
        phi += scale * s.defocus * 0.5 * r2;
        // astig: cAstX pairs B1=0.5(u²-v²) with TRA basis (u,-v) coef s.astigX;
        //        cAstY pairs B2=uv with TRA basis (v,u) coef s.astigY
        phi += scale * (s.astigX * 0.5 * (u * u - v * v) + s.astigY * u * v);
        // coma: cComaX pairs B3=0.5 u r2 with basis3 x-component; cComaY <-> B4
        phi += scale * (s.comaX * 0.5 * u * r2 + s.comaY * 0.5 * v * r2);
        // spherical B5 = 0.25 r4
        phi += scale * s.spherical * 0.25 * r2 * r2;
      }
      phi += eDef(u, v) + eAst(u, v) + eComa(u, v) + eSph(u, v);
      phase[y * n + x] = phi;
    }
  }
  return phase;
}

// ---- radix-2 iterative FFT (in place, separate re/im arrays) ----
function fft1d(re: Float64Array, im: Float64Array, n: number, inverse: boolean) {
  // bit reversal
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!; re[i] = re[j]!; re[j] = tr;
      const ti = im[i]!; im[i] = im[j]!; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((2 * Math.PI) / len) * (inverse ? 1 : -1);
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cwr = 1, cwi = 0;
      for (let j = 0; j < half; j++) {
        const ur = re[i + j]!, ui = im[i + j]!;
        const vr = re[i + j + half]! * cwr - im[i + j + half]! * cwi;
        const vi = re[i + j + half]! * cwi + im[i + j + half]! * cwr;
        re[i + j] = ur + vr; im[i + j] = ui + vi;
        re[i + j + half] = ur - vr; im[i + j + half] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

function fft2(re: Float64Array, im: Float64Array, n: number) {
  const rowR = new Float64Array(n), rowI = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    const off = y * n;
    for (let x = 0; x < n; x++) { rowR[x] = re[off + x]!; rowI[x] = im[off + x]!; }
    fft1d(rowR, rowI, n, false);
    for (let x = 0; x < n; x++) { re[off + x] = rowR[x]!; im[off + x] = rowI[x]!; }
  }
  const colR = new Float64Array(n), colI = new Float64Array(n);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) { colR[y] = re[y * n + x]!; colI[y] = im[y * n + x]!; }
    fft1d(colR, colI, n, false);
    for (let y = 0; y < n; y++) { re[y * n + x] = colR[y]!; im[y * n + x] = colI[y]!; }
  }
}

/** Compute the PSF for a system + wavefront/focus settings.
 *  The pupil is sampled on a P×P grid and zero-padded into an N×N FFT grid
 *  (N >= P); the padding oversamples the PSF so the Airy disk spans several px. */
export function computePsf(sys: OpticalSystem, wp: WavefrontPhase, opts: PupilMaskOptions = {}): PsfResult {
  const n = opts.n ?? 512; // FFT size
  const P = Math.min(n, opts.pupilN ?? 256); // pupil sampling size
  const obs = opts.obstructionRatio ?? obstructionRatio(sys);
  const vanes = opts.vanes ?? sys.tube.spiderVanes;
  const vaneWidth = opts.vaneWidth ?? sys.tube.spiderWidth / (2 * sys.pupilRadius);

  const maskP = buildMask(P, { obstructionRatio: obs, vanes, vaneWidth });
  const phaseP = buildPhase(P, wp);

  // Embed the pupil field at the centre of the N×N FFT array (zero padding).
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  const off = (n - P) >> 1;
  for (let py = 0; py < P; py++) {
    for (let px = 0; px < P; px++) {
      const si = py * P + px;
      const di = (py + off) * n + (px + off);
      re[di] = maskP[si]! * Math.cos(phaseP[si]!);
      im[di] = maskP[si]! * Math.sin(phaseP[si]!);
    }
  }
  fft2(re, im, n);

  // Shift DC to centre and compute intensity.
  const psf = new Float32Array(n * n);
  let peak = 0;
  const half = n >> 1;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sx = (x + half) % n, sy = (y + half) % n; // fftshift
      const idx = sy * n + sx;
      const inten = re[idx]! * re[idx]! + im[idx]! * im[idx]!;
      psf[y * n + x] = inten;
      if (inten > peak) peak = inten;
    }
  }
  for (let i = 0; i < psf.length; i++) psf[i] /= peak;

  // Strehl vs ideal unaberrated PSF with the same pupil mask/padding.
  const re0 = new Float64Array(n * n), im0 = new Float64Array(n * n);
  for (let py = 0; py < P; py++) for (let px = 0; px < P; px++) {
    const si = py * P + px;
    const di = (py + off) * n + (px + off);
    re0[di] = maskP[si]!;
  }
  fft2(re0, im0, n);
  let peak0 = 0;
  for (let i = 0; i < n * n; i++) { const v = re0[i]! ** 2 + im0[i]! ** 2; if (v > peak0) peak0 = v; }
  const strehl = Math.min(1, peak / peak0);

  // Radial profile about the centre (used for both encircled energy and FWHM).
  const cx = half, cy = half;
  const maxR = half - 2;
  const ee = new Float64Array(maxR + 1);
  const radSum = new Float64Array(maxR + 1);
  const radCnt = new Float64Array(maxR + 1);
  let total = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) total += psf[y * n + x]!;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const r = Math.min(maxR, Math.hypot(x - cx, y - cy) | 0);
    const v = psf[y * n + x]!;
    ee[r] += v;
    radSum[r] += v;
    radCnt[r] += 1;
  }
  const rad = new Float64Array(maxR + 1);
  for (let r = 0; r <= maxR; r++) rad[r] = radCnt[r] ? radSum[r]! / radCnt[r]! : 0;
  // FWHM from the half-max crossing of the radial profile with interpolation.
  const peakRad = rad[0]!;
  let rHalf = maxR;
  for (let r = 1; r <= maxR; r++) {
    if (rad[r]! < peakRad * 0.5) {
      const y0 = rad[r - 1]!, y1 = rad[r]!;
      const frac = (peakRad * 0.5 - y0) / (y1 - y0 || 1);
      rHalf = (r - 1) + Math.max(0, Math.min(1, frac));
      break;
    }
  }
  const fwhmPx = 2 * rHalf;
  let acc = 0;
  const eeR: [number, number, number] = [0, 0, 0];
  const targets = [0.5, 0.8, 0.9];
  let ti = 0;
  for (let r = 0; r <= maxR && ti < 3; r++) {
    acc += ee[r]!;
    while (ti < 3 && acc / total >= targets[ti]!) { eeR[ti] = r; ti++; }
  }

  // Angular scale: pupil P samples span 2Rp (Δp = 2Rp/P); the N-point FFT bin
  // spacing in the focal plane is λF/(N Δp), hence per pixel (after fftshift):
  //   arcsec/px = λ/(2Rp) * (P/N) * 206265.
  const lambdaMm = wp.lambdaMm;
  const arcsecPerPixel = (lambdaMm / (2 * wp.pupilRadiusMm)) * (P / n) * 206264.806;
  const mmPerPx = (arcsecPerPixel / 206264.806) * wp.eflMm;
  const airyMm = 1.22 * lambdaMm * wp.eflMm / (2 * wp.pupilRadiusMm);
  const airyRadiusPx = airyMm / mmPerPx;

  return {
    n, psf, mask: maskP, phase: phaseP, peak, strehl, fwhmPx,
    eePx: eeR,
    arcsecPerPixel,
    airyRadiusPx,
  };
}

/** Render a PSF result to an ImageData-ish RGBA Uint8ClampedArray with a log stretch + colormap. */
export function psfToImageData(psf: Float32Array, n: number, opts: { log?: boolean; gamma?: number; zoom?: number } = {}): ImageData {
  const log = opts.log ?? true;
  const gamma = opts.gamma ?? 0.6;
  const img = new ImageData(n, n);
  // find a display floor: use log scale relative to peak
  for (let i = 0; i < n * n; i++) {
    let v = psf[i]!;
    if (log) {
      v = Math.log10(1 + v * 1e4) / Math.log10(1 + 1e4); // ~0..1 with floor
    }
    v = Math.pow(Math.max(0, v), gamma);
    // hot colormap: black -> deep blue -> magenta -> orange -> white
    const r = Math.min(255, 255 * Math.pow(v, 0.8));
    const g = Math.min(255, 255 * Math.pow(Math.max(0, v - 0.25) / 0.75, 1.2) * 0.9);
    const b = Math.min(255, 255 * Math.pow(Math.max(0, v - 0.55) / 0.45, 1.1));
    const o = i * 4;
    img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
  }
  return img;
}
