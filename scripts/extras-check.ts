// Extra runtime checks: tolerance sweeps across designs + PSF sampling metrics.
import { BUILTIN_DESIGNS } from '../src/core/designs';
import { toleranceSweep } from '../src/core/tolerance';
import { computePsf, obstructionRatio } from '../src/core/diffraction';
import { fitSeidel } from '../src/core/analysis';
import { traceBatch } from '../src/core/trace';

for (const sys of BUILTIN_DESIGNS) {
  console.log(`\n■ ${sys.name}`);
  for (const param of ['decenterX', 'tiltX', 'spacing'] as const) {
    const sw = toleranceSweep(sys, 'primary', param, undefined, { rays: 2500, criterionMm: 0.05 });
    console.log(`  ${param.padEnd(10)} nominalAxis=${sw.nominalAxis.toFixed(4)} edge=${sw.nominalEdge.toFixed(4)} ` +
      `limit-=${sw.limitNegative?.toFixed(2) ?? '—'} limit+=${sw.limitPositive?.toFixed(2) ?? '—'} ${sw.unit}`);
  }
  // PSF on-axis with fitted seidel
  const r = traceBatch(sys, { count: 6000, pattern: 'disk', seed: 7 });
  const seidel = fitSeidel(r);
  const wf = { lambdaMm: sys.wavelengthNm / 1e6, eflMm: sys.targetEFL, pupilRadiusMm: sys.pupilRadius, seidel, focusShiftMm: 0 };
  const psf = computePsf(sys, wf, { n: 512, pupilN: 256 });
  const ideal = computePsf(sys, { ...wf, seidel: null }, { n: 512, pupilN: 256 });
  console.log(`  PSF obsRatio=${obstructionRatio(sys).toFixed(3)} arcsec/px=${psf.arcsecPerPixel.toFixed(3)} ` +
    `AiryR=${psf.airyRadiusPx.toFixed(2)}px (${(psf.airyRadiusPx * psf.arcsecPerPixel).toFixed(2)}″) ` +
    `FWHM=${psf.fwhmPx.toFixed(2)}px (${(psf.fwhmPx * psf.arcsecPerPixel).toFixed(2)}″) ` +
    `Strehl=${psf.strehl.toFixed(3)} idealFWHM=${ideal.fwhmPx.toFixed(2)}px EE=[${psf.eePx.map((x) => x.toFixed(1)).join(',')}]px`);
}
console.log('\nEXTRAS CHECK DONE');
