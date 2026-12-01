// Page 6: 磨镜检测 — Foucault knife-edge shadow simulation with defect
// presets (perfect sphere / parabola / turned edge / zonal / centre hill /
// astigmatism / rough), knife and focus controls, auto knife sweep, and
// side-by-side comparison with an uploaded real Foucault photo (NCC score).

import { h, clear, slider, toast } from '../dom';
import { store } from '../store';
import {
  simulateFoucault, foucaultToImageData, compareFoucaultPhoto,
  type FoucaultPreset, type FoucaultParams,
} from '../../core/foucault';

const PRESETS: Array<{ id: FoucaultPreset; label: string; hint: string }> = [
  { id: 'sphere-perfect', label: '理想球面', hint: '刀口过焦点时整镜均匀变暗' },
  { id: 'parabola', label: '抛物面（磨制目标）', hint: '球-抛面形差产生的典型阴影' },
  { id: 'tde', label: '边缘下垂 TDE', hint: '边缘一圈先暗/亮，星点拖尾常见原因' },
  { id: 'zone', label: '环带误差', hint: '同心圆状明暗环带' },
  { id: 'center', label: '中心凸起', hint: '中心区域阴影反转' },
  { id: 'astig', label: '像散', hint: '阴影随方向不对称' },
  { id: 'rough', label: '磨纹/粗糙', hint: '细碎斑驳阴影' },
];

export function mount(root: HTMLElement): { destroy?: () => void } {
  const sys = store.current;
  const primary = sys.surfaces.find((s) => s.role === 'primary');
  const defaultRoc = primary && isFinite(primary.R) ? Math.abs(primary.R) : 2000;
  const defaultD = sys.pupilRadius * 2;

  root.appendChild(h('div', { class: 'page-head' },
    h('h1', null, '磨镜检测 · 傅科刀口阴影模拟'),
    h('p', null, '模拟刀口在曲率中心附近切割反射光束时镜面上的阴影：面形斜率误差被放大为刀口面落点偏移。选择缺陷预置并调节刀口位置/离焦，观察阴影变化；可上传你的实拍傅科照片做对比（归一化互相关评分）。')));

  const state: FoucaultParams = {
    diameter: defaultD,
    roc: defaultRoc,
    focusOffset: 0,
    knifeX: 0,
    softness: 0.03,
    preset: 'tde',
    errorScale: 1.2,
    seed: 20240601,
    resolution: 300,
    knifeSide: -1,
  };

  // ---- preset buttons ----
  const presetBar = h('div', { class: 'card', style: { marginBottom: '14px' } });
  presetBar.appendChild(h('h2', null, '面形缺陷预置'));
  const presetRow = h('div', { class: 'pill-row' });
  presetBar.appendChild(presetRow);
  const presetHint = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } });
  presetBar.appendChild(presetHint);
  root.appendChild(presetBar);

  const grid = h('div', { class: 'grid cols-2' });
  root.appendChild(grid);

  // ---- simulation card ----
  const simCard = h('div', { class: 'card' });
  simCard.appendChild(h('h2', null, '傅科阴影图（模拟）', h('span', { class: 'tag' }, 'Foucaultgram')));
  const canvasFrame = h('div', { class: 'canvas-frame', style: { height: '460px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#000' } });
  const simCanvas = h('canvas', { style: { maxWidth: '100%', maxHeight: '100%', borderRadius: '6px' } }) as HTMLCanvasElement;
  canvasFrame.appendChild(simCanvas);
  simCard.appendChild(canvasFrame);
  const simMeta = h('div', { class: 'stat-tiles', style: { marginTop: '10px' } });
  simCard.appendChild(simMeta);
  grid.appendChild(simCard);

  // ---- controls + compare card ----
  const rightCol = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px', minWidth: '0' } });
  grid.appendChild(rightCol);

  const ctrlCard = h('div', { class: 'card' });
  ctrlCard.appendChild(h('h2', null, '刀口与面形控制'));
  rightCol.appendChild(ctrlCard);

  const rocSlider = slider({ label: '曲率半径 ROC', min: 500, max: 4000, step: 10, value: state.roc, unit: ' mm', onChange: (v) => { state.roc = v; scheduleRender(); } });
  ctrlCard.appendChild(rocSlider);
  const dSlider = slider({ label: '镜口径', min: 100, max: 400, step: 10, value: state.diameter, unit: ' mm', onChange: (v) => { state.diameter = v; scheduleRender(); } });
  ctrlCard.appendChild(dSlider);
  const focusSlider = slider({ label: '刀口纵向离焦（镜内/镜外）', min: -25, max: 25, step: 0.5, value: 0, unit: ' mm', format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`, onChange: (v) => { state.focusOffset = v; scheduleRender(); } });
  ctrlCard.appendChild(focusSlider);
  const knifeSliderWrap = h('div');
  const knifeSlider = slider({ label: '刀口切深位置', min: -8, max: 8, step: 0.01, value: 0, unit: ' mm', format: (v) => v.toFixed(3), onChange: (v) => { state.knifeX = v; renderShadingOnly(); } });
  knifeSliderWrap.appendChild(knifeSlider);
  ctrlCard.appendChild(knifeSliderWrap);
  const softSlider = slider({ label: '刀口锐度（衍射/散射柔化）', min: 0.005, max: 0.2, step: 0.005, value: state.softness, format: (v) => v.toFixed(3), onChange: (v) => { state.softness = v; renderShadingOnly(); } });
  ctrlCard.appendChild(softSlider);
  const scaleSlider = slider({ label: '缺陷幅度倍率', min: 0, max: 3, step: 0.1, value: state.errorScale, format: (v) => `${v.toFixed(1)}×`, onChange: (v) => { state.errorScale = v; scheduleRender(); } });
  ctrlCard.appendChild(scaleSlider);

  const sideSeg = h('div', { class: 'seg', style: { marginBottom: '10px' } },
    h('button', { class: 'active', onClick: (e: MouseEvent) => { state.knifeSide = -1; setSeg(e.currentTarget as HTMLButtonElement); render(); } }, '刀口从左切入'),
    h('button', { onClick: (e: MouseEvent) => { state.knifeSide = 1; setSeg(e.currentTarget as HTMLButtonElement); render(); } }, '刀口从右切入'),
  );
  ctrlCard.appendChild(h('div', { class: 'field' }, h('label', null, '刀口方向'), sideSeg));

  const sweepBtn = h('button', { class: 'btn primary', onClick: () => toggleSweep() }, '▶ 自动扫刀口');
  ctrlCard.appendChild(h('div', { class: 'card-actions' }, sweepBtn,
    h('button', { class: 'btn', onClick: () => { state.knifeX = 0; (knifeSlider.querySelector('input') as HTMLInputElement).value = '0'; render(); } }, '刀口归零')));

  // ---- photo compare ----
  const cmpCard = h('div', { class: 'card' });
  cmpCard.appendChild(h('h2', null, '与实拍傅科照片对比'));
  const drop = h('div', { class: 'upload-drop' }, '📷 点击或拖入实拍 Foucault 照片（JPG/PNG）');
  const fileInput = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } }) as HTMLInputElement;
  drop.appendChild(fileInput);
  cmpCard.appendChild(drop);
  const cmpResult = h('div');
  cmpCard.appendChild(cmpResult);
  rightCol.appendChild(cmpCard);

  function setSeg(btn: HTMLButtonElement) {
    sideSeg.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  }

  function renderPresetBar() {
    clear(presetRow);
    for (const p of PRESETS) {
      const b = h('button', {
        class: `btn sm ${state.preset === p.id ? 'active' : ''}`,
        onClick: () => { state.preset = p.id; presetHint.textContent = p.hint; renderPresetBar(); render(); },
      }, p.label);
      presetRow.appendChild(b);
    }
    presetHint.textContent = PRESETS.find((p) => p.id === state.preset)?.hint ?? '';
  }

  let lastResult: ReturnType<typeof simulateFoucault> | null = null;
  let renderTimer: ReturnType<typeof setTimeout> | null = null;
  let sweepRaf = 0;
  let sweepOn = false;
  let sweepT = 0;

  function paintSim(res: ReturnType<typeof simulateFoucault>) {
    const img = foucaultToImageData(res);
    simCanvas.width = res.size; simCanvas.height = res.size;
    const ctx = simCanvas.getContext('2d')!;
    ctx.putImageData(img, 0, 0);
    clear(simMeta);
    simMeta.appendChild(tile('暗化比例', `${(res.darkFraction * 100).toFixed(0)}%`, ''));
    simMeta.appendChild(tile('网格', `${res.size}²`, ''));
    simMeta.appendChild(tile('刀口 x', `${state.knifeX.toFixed(3)} mm`, ''));
    simMeta.appendChild(tile('离焦 Δ', `${state.focusOffset.toFixed(1)} mm`, ''));
  }

  function tile(k: string, v: string, u: string) {
    return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v', style: { fontSize: '16px' } }, v, h('span', { class: 'u' }, ` ${u}`)));
  }

  /** Full re-simulation (preset / ROC / focus / scale / resolution changes). */
  function render() {
    if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
    lastResult = simulateFoucault(state);
    paintSim(lastResult);
    // sync knife slider range to the computed sensible range
    const input = knifeSlider.querySelector('input') as HTMLInputElement;
    if (input) { input.min = String(-lastResult.knifeRange); input.max = String(lastResult.knifeRange); }
  }

  /** Cheap shading-only update when only knife position/softness/side changes. */
  function renderShadingOnly() {
    if (!lastResult) { render(); return; }
    // Re-run is simplest and fast enough at 300²; keep a debounce for drags.
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(() => render(), 40);
  }

  function scheduleRender() {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 60);
  }

  function toggleSweep() {
    sweepOn = !sweepOn;
    sweepBtn.textContent = sweepOn ? '⏸ 停止扫刀口' : '▶ 自动扫刀口';
    sweepBtn.classList.toggle('primary', !sweepOn);
    if (sweepOn) {
      const tick = () => {
        if (!sweepOn) return;
        sweepT += 0.03;
        const range = lastResult?.knifeRange ?? 6;
        state.knifeX = Math.sin(sweepT) * range * 0.9;
        const input = knifeSlider.querySelector('input') as HTMLInputElement;
        if (input) { input.value = String(state.knifeX); (knifeSlider.querySelector('.val') as HTMLElement)!.textContent = state.knifeX.toFixed(3) + ' mm'; }
        render();
        sweepRaf = requestAnimationFrame(tick);
      };
      sweepRaf = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(sweepRaf);
    }
  }

  // ---- photo upload ----
  async function handleFile(file: File) {
    if (!file.type.startsWith('image/')) { toast('请选择图片文件'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    if (!lastResult) render();
    const cmp = await compareFoucaultPhoto(img, lastResult!, 180);
    URL.revokeObjectURL(url);
    clear(cmpResult);
    const scorePct = (cmp.score * 100).toFixed(1);
    const scoreCls = cmp.score > 0.7 ? 'good' : cmp.score > 0.4 ? 'warn' : 'bad';
    cmpResult.appendChild(h('div', { class: 'stat-tiles', style: { marginBottom: '10px' } },
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '与模拟图相关性 NCC'),
        h('div', { class: `v ${scoreCls}` }, `${scorePct}%`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '提示'),
        h('div', { class: 'v', style: { fontSize: '12px' } }, cmp.score > 0.7 ? '面形特征吻合良好' : '可尝试切换预置/调刀口离焦'))));
    const pair = h('div', { class: 'grid cols-2', style: { gap: '8px' } });
    const photoCv = h('canvas', { class: 'compare-img' }) as HTMLCanvasElement;
    const simCv = h('canvas', { class: 'compare-img' }) as HTMLCanvasElement;
    paintGray180(photoCv, cmp.photoGray);
    paintGray180(simCv, cmp.simGray);
    pair.appendChild(h('div', null, h('div', { class: 'faint', style: { fontSize: '11px', marginBottom: '4px' } }, '实拍（归一化）'), photoCv));
    pair.appendChild(h('div', null, h('div', { class: 'faint', style: { fontSize: '11px', marginBottom: '4px' } }, '模拟（归一化）'), simCv));
    cmpResult.appendChild(pair);
    toast(`对比完成，相关度 ${scorePct}%`);
  }

  function paintGray180(cv: HTMLCanvasElement, gray: Float32Array) {
    const N = 180;
    cv.width = N; cv.height = N;
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(N, N);
    for (let i = 0; i < N * N; i++) {
      const v = Math.round(255 * gray[i]!);
      img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) handleFile(f); });
  drop.addEventListener('click', (e) => { if (e.target !== fileInput) fileInput.click(); });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drag'); const f = e.dataTransfer?.files?.[0]; if (f) handleFile(f); });

  renderPresetBar();
  render();

  return {
    destroy: () => { if (renderTimer) clearTimeout(renderTimer); cancelAnimationFrame(sweepRaf); sweepOn = false; },
  };
}
