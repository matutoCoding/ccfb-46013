// Acceptance / verification script (run via `npm run verify`):
//   1. paraxial EFL vs independent closed-form analytic formula  (< 0.01%)
//   2. exact conic tracer spot statistics for all three designs
//   3. 1,000,000-ray batch trace timing (< 3000 ms)
// Bundled with esbuild and run under Node 22 (see package.json).

import { BUILTIN_DESIGNS, NEWTONIAN_200F5 } from '../src/core/designs';
import { paraxialReport } from '../src/core/paraxial';
import { traceBatch } from '../src/core/trace';
import type { OpticalSystem } from '../src/core/types';

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  const tag = cond ? 'PASS' : 'FAIL';
  if (!cond) failures++;
  console.log(`[${tag}] ${name}${extra ? '  — ' + extra : ''}`);
}

function spotStats(r: { ix: Float64Array; iy: Float64Array; status: Uint8Array; hitCount: number; count: number }) {
  let n = 0, sx = 0, sy = 0, s2 = 0, maxR = 0;
  for (let i = 0; i < r.count; i++) {
    if (r.status[i] !== 0) continue;
    const x = r.ix[i]!, y = r.iy[i]!;
    n++;
    sx += x; sy += y;
    const rr = Math.hypot(x, y);
    s2 += x * x + y * y;
    if (rr > maxR) maxR = rr;
  }
  const cx = n ? sx / n : 0, cy = n ? sy / n : 0;
  const rms = n ? Math.sqrt(s2 / n) : Infinity;
  return { n, cx, cy, rms, maxR, hitRate: r.count ? n / r.count : 0 };
}

/** Independent textbook formula computed straight from raw surface data. */
function independentAnalytic(sys: OpticalSystem): number {
  const p = sys.surfaces.find((s) => s.role === 'primary')!;
  const img = sys.surfaces.find((s) => s.role === 'image')!;
  const f1 = Math.abs(p.R) / 2;
  if (sys.config === 'newtonian') return f1;
  const sec = sys.surfaces.find((s) => s.role === 'secondary')!;
  const ax = sys.sysAxis;
  const d =
    (p.center[0] - sec.center[0]) * ax[0] + (p.center[1] - sec.center[1]) * ax[1] + (p.center[2] - sec.center[2]) * ax[2];
  const L =
    (img.center[0] - sec.center[0]) * ax[0] + (img.center[1] - sec.center[1]) * ax[1] + (img.center[2] - sec.center[2]) * ax[2];
  return (L * f1) / (f1 - d);
}

console.log('='.repeat(78));
console.log(' Telescope Optics Lab — core verification');
console.log('='.repeat(78));

for (const sys of BUILTIN_DESIGNS) {
  console.log(`\n■ ${sys.name}  (${sys.id})`);
  const rep = paraxialReport(sys);
  const independent = independentAnalytic(sys);

  console.log(`  解析公式: ${rep.formula}`);
  console.log(`  ${rep.detail}`);
  console.log(`  近轴追迹 EFL (U向) = ${rep.eflU.toFixed(6)} mm`);
  console.log(`  近轴追迹 EFL (V向) = ${rep.eflV.toFixed(6)} mm`);
  console.log(`  解析 EFL (模块)    = ${rep.analytic.toFixed(6)} mm`);
  console.log(`  解析 EFL (独立复算) = ${independent.toFixed(6)} mm`);
  console.log(`  轴上近轴残差       = ${rep.onAxisImageRadius.toExponential(3)} mm`);
  const errModule = Math.abs(rep.efl - rep.analytic) / rep.analytic;
  const errIndependent = Math.abs(rep.efl - independent) / independent;
  console.log(`  相对误差(对模块公式) = ${(errModule * 100).toExponential(4)} %`);
  console.log(`  相对误差(对独立公式) = ${(errIndependent * 100).toExponential(4)} %`);
  check(`${sys.config}: 近轴焦距 vs 解析公式 < 0.01%`, errIndependent < 1e-4,
    `err=${(errIndependent * 100).toExponential(3)}%`);
  check(`${sys.config}: 轴上近轴光线落焦 (残差<1e-6 mm)`, rep.onAxisImageRadius < 1e-6,
    `r=${rep.onAxisImageRadius.toExponential(2)} mm`);

  // Exact tracer: on-axis full-aperture spot (20k rays)
  const onAxis = traceBatch(sys, { count: 20000, pattern: 'disk', seed: 7, fieldU: 0, fieldV: 0 });
  const st0 = spotStats(onAxis);
  console.log(`  轴上点列: 命中 ${st0.n}/${onAxis.count} (${(st0.hitRate * 100).toFixed(1)}%), ` +
    `RMS=${st0.rms.toFixed(4)} mm, max=${st0.maxR.toFixed(4)} mm, centroid=(${st0.cx.toFixed(4)},${st0.cy.toFixed(4)})`);

  // Edge field spot
  const f = sys.fields[Math.min(2, sys.fields.length - 1)]!;
  const edge = traceBatch(sys, { count: 20000, pattern: 'disk', seed: 11, fieldU: f.u, fieldV: f.v });
  const stE = spotStats(edge);
  console.log(`  视场 ${f.label}: 命中 ${stE.n}/${edge.count} (${(stE.hitRate * 100).toFixed(1)}%), ` +
    `RMS=${stE.rms.toFixed(4)} mm, max=${stE.maxR.toFixed(4)} mm`);
}

// ---- 1,000,000-ray performance (the headline budget) ----
console.log('\n■ 百万光线性能（牛顿 200/f5，CPU 热循环）');
// warm-up + small correctness run
traceBatch(NEWTONIAN_200F5, { count: 1000, pattern: 'disk', seed: 1 });
const tWall0 = Date.now();
const big = traceBatch(NEWTONIAN_200F5, { count: 1_000_000, pattern: 'disk', seed: 42 });
const wallMs = Date.now() - tWall0;
const bigStats = spotStats(big);
console.log(`  内核计时 elapsedMs = ${big.elapsedMs.toFixed(1)} ms`);
console.log(`  墙钟(含引擎构建)   = ${wallMs} ms`);
console.log(`  吞吐               = ${(1_000_000 / big.elapsedMs * 1000).toFixed(0)} rays/s`);
console.log(`  命中探测器         = ${big.hitCount}/1000000 (${(big.hitCount / 10000).toFixed(2)}%)`);
console.log(`  轴上 RMS           = ${bigStats.rms.toFixed(5)} mm, max=${bigStats.maxR.toFixed(4)} mm`);
check('1,000,000 rays traced within 3000 ms (kernel)', big.elapsedMs < 3000, `${big.elapsedMs.toFixed(0)} ms`);
check('1M on-axis Newtonian spot is diffraction/geometrically tight (RMS<0.05mm)', bigStats.rms < 0.05,
  `RMS=${bigStats.rms.toFixed(5)} mm`);
check('1M run obstruction survival ~90-100%', big.hitCount > 900_000, `hit=${big.hitCount}`);

// ---- asphere path timing (SCT corrector Newton refinement), 200k ----
const sct = BUILTIN_DESIGNS.find((d) => d.config === 'sct')!;
const asp = traceBatch(sct, { count: 200_000, pattern: 'disk', seed: 5 });
const aspStats = spotStats(asp);
console.log(`\n■ SCT 非球面路径 200k: ${asp.elapsedMs.toFixed(1)} ms, 命中 ${asp.hitCount}, 轴上 RMS=${aspStats.rms.toFixed(4)} mm`);
check('asphere Newton path completes 200k under 1500 ms', asp.elapsedMs < 1500, `${asp.elapsedMs.toFixed(0)} ms`);

console.log('\n' + '='.repeat(78));
if (failures > 0) {
  console.log(`VERIFY FAILED: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('ALL VERIFICATION CHECKS PASSED');
console.log('='.repeat(78));
