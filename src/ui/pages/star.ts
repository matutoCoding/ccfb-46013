// Page 5: 星点衍射模拟 — Fraunhofer PSF via 2D FFT of the pupil field with
// the traced Seidel wavefront plus through-focus defocus. Shows the main PSF,
// metrics and a pre/post-focus strip.

import { h, clear, slider, selectInput } from '../dom';
import { psfImage } from '../plot';
import { store } from '../store';
import { computePsf, obstructionRatio } from '../../core/diffraction';
import { fitSeidel } from '../../core/analysis';
import { traceBatch } from '../../core/trace';
import type { SeidelFit } from '../../core/analysis';

export function mount(root: HTMLElement): { destroy?: () => void } {
  let cancelled = false;
  const sys = store.current;
  const efl = sys.targetEFL;
  const lambdaNm = store.wavelengthNm;
  const lambdaMm = lambdaNm / 1e6;

  root.appendChild(h('div', { class: 'page-head' },
    h('h1', null, '星点衍射模拟'),
    h('p', null, '把点列图分解出的像差系数换算成瞳孔波前相位，叠加中央遮挡与蜘蛛纹，做二维 FFT 得到衍射星点；拖动离焦量可看对焦前后的光斑变化（含艾里斑参考）。')));

  const controls = h('div', { class: 'card', style: { marginBottom: '14px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px,1fr))', gap: '14px' } });
  root.appendChild(controls);

  let fieldIdx = 0;
  let seidel: SeidelFit | null = null;
  let useAberration = true;
  let psfN = 512;
  let focusDelta = 0;

  const fieldSelect = selectInput({
    label: '视场',
    value: String(fieldIdx),
    options: sys.fields.map((f, i) => ({ value: String(i), label: f.label ?? `视场 ${f.u},${f.v}°` })),
    onChange: (v) => { fieldIdx = Number(v); loadField(); },
  });
  controls.appendChild(fieldSelect);

  const resSelect = selectInput({
    label: 'FFT 分辨率',
    value: String(psfN),
    options: [{ value: '256', label: '256²（快）' }, { value: '512', label: '512²（精细）' }, { value: '1024', label: '1024²（慢）' }],
    onChange: (v) => { psfN = Number(v); renderMain(); },
  });
  controls.appendChild(resSelect);

  const aberrCheck = h('label', { class: 'check', style: { alignSelf: 'end', paddingBottom: '8px' } },
    (() => { const cb = h('input', { type: 'checkbox', checked: true, onChange: (e: Event) => { useAberration = (e.target as HTMLInputElement).checked; renderMain(); renderStrip(); } }) as HTMLInputElement; return cb; })(),
    '叠加追迹像差（关闭=理想艾里）');
  controls.appendChild(aberrCheck);

  const focusWrap = h('div', { style: { gridColumn: '1 / -1' } });
  const focusSlider = slider({
    label: '离焦量 Δ（对焦前后）', min: -1, max: 1, step: 0.005, value: 0, unit: ' mm',
    format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(3)} mm`,
    onChange: (v) => { focusDelta = v; scheduleMain(); },
  });
  focusWrap.appendChild(focusSlider);
  controls.appendChild(focusWrap);

  // metrics tiles
  const tiles = h('div', { class: 'stat-tiles', style: { marginBottom: '14px' } });
  root.appendChild(tiles);

  // main PSF
  const mainCard = h('div', { class: 'card' });
  mainCard.appendChild(h('h2', null, '衍射星点 PSF', h('span', { class: 'tag' }, `${lambdaNm} nm · 遮挡 ${(obstructionRatio(sys) * 100).toFixed(0)}%`)));
  const mainFrame = h('div', { class: 'canvas-frame', style: { height: '480px' } });
  const mainCanvas = h('canvas', { style: { width: '100%', height: '100%' } }) as HTMLCanvasElement;
  mainFrame.appendChild(mainCanvas);
  mainCard.appendChild(mainFrame);
  root.appendChild(mainCard);

  // through-focus strip
  const stripCard = h('div', { class: 'card', style: { marginTop: '14px' } });
  stripCard.appendChild(h('h2', null, '对焦前后光斑序列'));
  const strip = h('div', { class: 'spot-grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(120px,1fr))' } });
  stripCard.appendChild(strip);
  root.appendChild(stripCard);

  let mainRaf = 0;
  function scheduleMain() {
    cancelAnimationFrame(mainRaf);
    mainRaf = requestAnimationFrame(() => renderMain());
  }

  function wavefront() {
    return {
      lambdaMm, eflMm: efl, pupilRadiusMm: sys.pupilRadius,
      seidel: useAberration ? seidel : null,
      focusShiftMm: focusDelta,
    };
  }

  function renderMetrics(res: ReturnType<typeof computePsf>) {
    clear(tiles);
    const fwhmArcsec = res.fwhmPx * res.arcsecPerPixel;
    const ee = res.eePx.map((px) => px * res.arcsecPerPixel);
    const items: Array<[string, string, string, string]> = [
      ['Strehl 比', res.strehl.toFixed(3), '', res.strehl > 0.8 ? 'good' : res.strehl > 0.5 ? 'warn' : 'bad'],
      ['FWHM', `${fwhmArcsec.toFixed(2)}″`, `(${res.fwhmPx.toFixed(1)} px)`, 'good'],
      ['艾里半径', `${(res.airyRadiusPx * res.arcsecPerPixel).toFixed(2)}″`, `(${res.airyRadiusPx.toFixed(1)} px)`, ''],
      ['EE50', `${ee[0]!.toFixed(2)}″`, '', ''],
      ['EE80', `${ee[1]!.toFixed(2)}″`, '', ''],
      ['EE90', `${ee[2]!.toFixed(2)}″`, '', ''],
    ];
    for (const [k, v, u, cls] of items) {
      tiles.appendChild(h('div', { class: 'stat' },
        h('div', { class: 'k' }, k),
        h('div', { class: `v ${cls}` }, v, h('span', { class: 'u' }, ` ${u}`))));
    }
  }

  function renderMain() {
    if (cancelled) return;
    try {
      const res = computePsf(sys, wavefront(), { n: psfN });
      psfImage(mainCanvas, res.psf, res.n, { height: 480 });
      renderMetrics(res);
    } catch (err) {
      console.error(err);
    }
  }

  function renderStrip() {
    clear(strip);
    if (cancelled) return;
    const positions = [-0.6, -0.3, -0.1, 0, 0.1, 0.3, 0.6];
    for (const d of positions) {
      const cell = h('div', { class: 'spot-cell' });
      const cv = h('canvas', { style: { width: '100%', height: '110px', display: 'block', borderRadius: '6px', background: '#05080e' } }) as HTMLCanvasElement;
      cell.appendChild(h('div', { class: 'spot-title', style: { fontSize: '11px' } }, `${d >= 0 ? '+' : ''}${d.toFixed(2)} mm`));
      cell.appendChild(cv);
      strip.appendChild(cell);
      // render at 256 for speed; use a fixed-height paint
      const res = computePsf(sys, { ...wavefront(), focusShiftMm: d }, { n: 256 });
      psfImage(cv, res.psf, 256, { height: 110 });
    }
  }

  async function loadField() {
    const f = sys.fields[fieldIdx]!;
    // CPU trace for the wavefront fit (deterministic, ~6k rays)
    const r = traceBatch(sys, { count: 6000, pattern: 'disk', seed: 77, fieldU: f.u, fieldV: f.v });
    seidel = fitSeidel(r);
    renderMain();
    renderStrip();
  }

  loadField();

  return { destroy: () => { cancelled = true; cancelAnimationFrame(mainRaf); } };
}
