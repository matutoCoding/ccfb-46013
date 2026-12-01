// Tune the built-in SCT design: optimize corrector asphere coefficients and
// secondary conic constant against traced spot RMS (on-axis + edge fields).
// Stage 1: fine on-axis 2D grid (a4 x K2). Stage 2: Nelder-Mead over (a4,a6,K2)
// on a multi-field objective. Prints values to paste into src/core/designs.ts.
// Run: npm run tune

import { SCT_200F10, cloneSystem } from '../src/core/designs';
import { traceBatch } from '../src/core/trace';

interface P { a4: number; a6: number; k2: number }

function applyParams(sys: ReturnType<typeof cloneSystem>, p: P) {
  const cf = sys.surfaces.find((s) => s.role === 'correctorFront')!;
  cf.asphere = [p.a4, p.a6];
  const sec = sys.surfaces.find((s) => s.role === 'secondary')!;
  sec.K = p.k2;
}

function centroidRms(r: ReturnType<typeof traceBatch>): { rms: number; hitRate: number } {
  let n = 0, sx = 0, sy = 0;
  for (let i = 0; i < r.count; i++) {
    if (r.status[i] !== 0) continue;
    n++; sx += r.ix[i]!; sy += r.iy[i]!;
  }
  if (n === 0) return { rms: 1e6, hitRate: 0 };
  const cx = sx / n, cy = sy / n;
  let v = 0;
  for (let i = 0; i < r.count; i++) {
    if (r.status[i] !== 0) continue;
    const dx = r.ix[i]! - cx, dy = r.iy[i]! - cy;
    v += dx * dx + dy * dy;
  }
  return { rms: Math.sqrt(v / n), hitRate: n / r.count };
}

const FIELDS: Array<[number, number, number]> = [
  [0, 0, 1.0],
  [0.3, 0, 0.8],
  [0, 0.3, 0.8],
  [0.3, 0.3, 0.6],
];

function objective(p: P, rays = 4000): number {
  const sys = cloneSystem(SCT_200F10);
  applyParams(sys, p);
  let total = 0;
  for (const [fu, fv, w] of FIELDS) {
    const r = traceBatch(sys, { count: rays, pattern: 'disk', seed: 99, fieldU: fu, fieldV: fv });
    const st = centroidRms(r);
    total += st.rms * w;
    if (st.hitRate < 0.8) total += (0.8 - st.hitRate) * 500;
  }
  return total;
}

function onAxisRms(a4: number, k2: number, rays = 12000): { rms: number; hit: number } {
  const sys = cloneSystem(SCT_200F10);
  applyParams(sys, { a4, a6: 0, k2 });
  const r = traceBatch(sys, { count: rays, pattern: 'disk', seed: 7 });
  const st = centroidRms(r);
  return { rms: st.rms, hit: st.hitRate };
}

// ---- Nelder-Mead on 3 params ----
function nelderMead(x0: P, steps: P, iters: number): P {
  const keys: (keyof P)[] = ['a4', 'a6', 'k2'];
  const simplex: Array<{ x: P; f: number }> = [];
  const mk = (x: P) => ({ x, f: objective(x) });
  simplex.push(mk(x0));
  for (let k = 0; k < 3; k++) {
    const x: P = { ...x0 };
    x[keys[k]!] += steps[keys[k]!];
    simplex.push(mk(x));
  }
  for (let it = 0; it < iters; it++) {
    simplex.sort((a, b) => a.f - b.f);
    const [lo, mid, hi] = [simplex[0]!, simplex[1]!, simplex[2]!];
    const centroid: P = {
      a4: (lo.x.a4 + mid.x.a4) / 2,
      a6: (lo.x.a6 + mid.x.a6) / 2,
      k2: (lo.x.k2 + mid.x.k2) / 2,
    };
    // reflection
    const xr: P = { a4: 2 * centroid.a4 - hi.x.a4, a6: 2 * centroid.a6 - hi.x.a6, k2: 2 * centroid.k2 - hi.x.k2 };
    const fr = objective(xr);
    if (fr < mid.f) {
      if (fr < lo.f) {
        const xe: P = { a4: 2 * xr.a4 - centroid.a4, a6: 2 * xr.a6 - centroid.a6, k2: 2 * xr.k2 - centroid.k2 };
        const fe = objective(xe);
        simplex[2] = fe < fr ? { x: xe, f: fe } : { x: xr, f: fr };
      } else simplex[2] = { x: xr, f: fr };
      continue;
    }
    // contraction
    const xc: P = { a4: 0.5 * (centroid.a4 + hi.x.a4), a6: 0.5 * (centroid.a6 + hi.x.a6), k2: 0.5 * (centroid.k2 + hi.x.k2) };
    const fc = objective(xc);
    if (fc < hi.f) { simplex[2] = { x: xc, f: fc }; continue; }
    // shrink
    for (let i = 1; i < 3; i++) {
      const x: P = {
        a4: lo.x.a4 + 0.5 * (simplex[i]!.x.a4 - lo.x.a4),
        a6: lo.x.a6 + 0.5 * (simplex[i]!.x.a6 - lo.x.a6),
        k2: lo.x.k2 + 0.5 * (simplex[i]!.x.k2 - lo.x.k2),
      };
      simplex[i] = { x, f: objective(x) };
    }
  }
  simplex.sort((a, b) => a.f - b.f);
  return simplex[0]!.x;
}

function main() {
  console.log('Stage 1: on-axis fine grid a4 x K2');
  let gridBest: P = { a4: 0, a6: 0, k2: -2 };
  let gridBestF = Infinity;
  const a4s: number[] = [];
  for (let i = -6; i <= 6; i++) a4s.push(i * 0.5e-9); // -3e-9 .. +3e-9 step 0.5e-9
  const k2s = [-3.0, -2.75, -2.5, -2.25, -2.0, -1.75, -1.5, -1.25, -1.0, -0.75];
  const rows: string[] = [];
  for (const k2 of k2s) {
    let line = `K2=${k2.toFixed(2)} `;
    for (const a4 of a4s) {
      const { rms, hit } = onAxisRms(a4, k2);
      const f = rms + (hit < 0.8 ? 100 : 0);
      line += `${rms < 1 ? rms.toFixed(2) : '  -- '} `;
      if (f < gridBestF) { gridBestF = f; gridBest = { a4, a6: 0, k2 }; }
    }
    rows.push(line);
  }
  console.log(rows.join('\n'));
  console.log(`grid best: ${JSON.stringify(gridBest)} onAxisScore=${gridBestF.toFixed(4)}`);

  console.log('\nStage 2: Nelder-Mead multi-field refine');
  const starts: P[] = [
    gridBest,
    { a4: 1.5e-9, a6: 0, k2: -2.2 },
    { a4: -1.5e-9, a6: 0, k2: -2.2 },
  ];
  let best: P = gridBest;
  let bestF = objective(best);
  for (const s0 of starts) {
    const p = nelderMead(s0, { a4: 0.8e-9, a6: 0.8e-12, k2: 0.25 }, 45);
    const f = objective(p, 6000);
    console.log(`  NM from ${JSON.stringify(s0)} -> ${JSON.stringify(p)} f=${f.toFixed(4)}`);
    if (f < bestF) { bestF = f; best = p; }
  }

  console.log('\n=== BEST SCT PARAMS ===');
  console.log(`asphere: [${best.a4.toExponential(4)}, ${best.a6.toExponential(4)}],  secondary K = ${best.k2.toFixed(4)}`);
  console.log(`multi-field score=${bestF.toFixed(4)}`);
  const sys = cloneSystem(SCT_200F10);
  applyParams(sys, best);
  for (const [fu, fv] of FIELDS) {
    const r = traceBatch(sys, { count: 20000, pattern: 'disk', seed: 7, fieldU: fu, fieldV: fv });
    const st = centroidRms(r);
    console.log(`  field(${fu},${fv}): hits=${(st.hitRate * 100).toFixed(1)}% RMS=${st.rms.toFixed(4)} mm = ${((st.rms / 2000) * 206265).toFixed(2)} arcsec`);
  }
}

main();
