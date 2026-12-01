// Page 7: 公差分析 — sweep decenter / tilt / spacing / radius errors on a
// chosen element, plot spot RMS vs perturbation with a "star broken"
// criterion, report crossing tolerances, and show a live perturbed spot.

import { h, clear, slider, selectInput, toast } from '../dom';
import { lineChart, spotPlot } from '../plot';
import { store } from '../store';
import {
  toleranceSweep, toleranceSpot, TOL_PARAM_META, surfaceLabel,
  type ToleranceParam, type ToleranceSweep,
} from '../../core/tolerance';
import { spotStats } from '../../core/analysis';

const CRITERION_MM = 0.05; // geometric RMS at which a star is judged "broken"

export function mount(root: HTMLElement): { destroy?: () => void } {
  let cancelled = false;
  const sys = store.current;

  root.appendChild(h('div', { class: 'page-head' },
    h('h1', null, '公差分析 · 偏心倾斜多少星点就坏'),
    h('p', null, '对选定镜片施加偏心、倾斜、间距或曲率误差，逐点追迹并计算轴上/边缘视场点列 RMS；曲线越过判定线（RMS 0.05 mm，约 5–10 角秒）即认为星点变坏，插值给出允许公差。下方可拖动单个扰动量查看实时点列。')));

  // ---- sweep controls ----
  const ctrl = h('div', { class: 'card', style: { marginBottom: '14px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px,1fr))', gap: '14px', alignItems: 'end' } });
  root.appendChild(ctrl);

  const roles = sys.surfaces
    .filter((s) => ['primary', 'secondary', 'diagonal', 'correctorFront'].includes(s.role))
    .map((s) => ({ value: s.role, label: `${surfaceLabel(sys, s.role)}（${s.role}）` }));
  let role = roles[0]?.value ?? 'primary';
  const roleSel = selectInput({ label: '被测镜片', value: role, options: roles, onChange: (v) => { role = v; runSweep(); } });
  ctrl.appendChild(roleSel);

  let param: ToleranceParam = 'decenterX';
  const paramSel = selectInput<ToleranceParam>({
    label: '误差类型', value: param,
    options: (Object.keys(TOL_PARAM_META) as ToleranceParam[]).map((k) => ({ value: k, label: `${TOL_PARAM_META[k].label}（${TOL_PARAM_META[k].unit}）` })),
    onChange: (v) => { param = v; liveValue = 0; syncLiveSlider(); runSweep(); },
  });
  ctrl.appendChild(paramSel);

  const runBtn = h('button', { class: 'btn primary' }, '▶ 运行公差扫描') as HTMLButtonElement;
  runBtn.addEventListener('click', () => runSweep());
  ctrl.appendChild(h('div', { class: 'field' }, h('label', null, '扫描'), runBtn));

  const sweepStatus = h('div', { class: 'muted', style: { fontSize: '12.5px', gridColumn: '1 / -1' } }, '选择参数后自动扫描…');
  ctrl.appendChild(sweepStatus);

  // ---- result chart + verdict ----
  const resultCard = h('div', { class: 'card' });
  resultCard.appendChild(h('h2', null, 'RMS 随公差变化', h('span', { class: 'tag' }, `判定线 ${CRITERION_MM} mm`)));
  const chartCanvas = h('canvas', { class: 'chart-canvas tall' }) as HTMLCanvasElement;
  resultCard.appendChild(chartCanvas);
  const verdict = h('div', { class: 'stat-tiles', style: { marginTop: '12px' } });
  resultCard.appendChild(verdict);
  root.appendChild(resultCard);

  // ---- live preview ----
  const liveCard = h('div', { class: 'card', style: { marginTop: '14px' } });
  liveCard.appendChild(h('h2', null, '单扰动实时点列预览'));
  const liveGrid = h('div', { class: 'grid cols-2' });
  liveCard.appendChild(liveGrid);
  const liveControls = h('div');
  liveGrid.appendChild(liveControls);
  const liveCanvasCell = h('div', { class: 'spot-cell' });
  const liveCanvas = h('canvas') as HTMLCanvasElement;
  const liveMeta = h('div', { class: 'spot-meta' });
  liveCanvasCell.appendChild(h('div', { class: 'spot-title' }, '扰动后点列'));
  liveCanvasCell.appendChild(liveCanvas);
  liveCanvasCell.appendChild(liveMeta);
  liveGrid.appendChild(liveCanvasCell);
  root.appendChild(liveCard);

  let sweep: ToleranceSweep | null = null;
  let liveValue = 0;
  let liveFieldIdx = 0;
  let liveRaf = 0;

  const fieldSeg = h('div', { class: 'seg', style: { marginBottom: '10px' } },
    h('button', { class: 'active', onClick: (e: MouseEvent) => { liveFieldIdx = 0; setSeg(e.currentTarget as HTMLButtonElement); scheduleLive(); } }, '轴上'),
    h('button', { onClick: (e: MouseEvent) => { liveFieldIdx = 1; setSeg(e.currentTarget as HTMLButtonElement); scheduleLive(); } }, `边缘视场 ${sys.fields[Math.min(2, sys.fields.length - 1)]?.label ?? ''}`),
  );
  liveControls.appendChild(h('div', { class: 'field' }, h('label', null, '预览视场'), fieldSeg));

  const liveSliderHost = h('div');
  liveControls.appendChild(liveSliderHost);

  function setSeg(btn: HTMLButtonElement) {
    fieldSeg.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  }

  function syncLiveSlider() {
    clear(liveSliderHost);
    const meta = TOL_PARAM_META[param];
    const [lo, hi] = meta.defaultRange;
    liveSliderHost.appendChild(slider({
      label: `${meta.label} 扰动量`, min: lo, max: hi, step: param === 'radius' ? 0.01 : (hi - lo) / 200,
      value: liveValue, unit: ` ${meta.unit}`,
      format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(param === 'radius' ? 2 : 2)} ${meta.unit}`,
      onChange: (v) => { liveValue = v; scheduleLive(); },
    }));
  }
  syncLiveSlider();

  function renderSweepChart() {
    if (!sweep) return;
    const meta = TOL_PARAM_META[sweep.param];
    lineChart(chartCanvas, {
      height: 300,
      xLabel: `${meta.label} (${meta.unit})`,
      yLabel: '点列 RMS (mm)',
      xFormat: (v) => v.toFixed(param === 'radius' ? 2 : 1),
      yFormat: (v) => v.toFixed(3),
      thresholds: [{ y: CRITERION_MM, color: '#ff6b7a', label: '星点变坏判定' }],
      series: [
        { label: '轴上 RMS', color: '#5ec8ff', markers: true, width: 2.2, points: sweep.points.map((p) => ({ x: p.value, y: p.rmsAxis > 100 ? NaN : p.rmsAxis })) },
        { label: '边缘 RMS', color: '#e8c87a', markers: true, width: 2.2, points: sweep.points.map((p) => ({ x: p.value, y: p.rmsEdge > 100 ? NaN : p.rmsEdge })) },
      ],
    });
    clear(verdict);
    const lim = (v: number | null) => v === null ? '扫描范围内未超限' : `${v >= 0 ? '+' : ''}${v.toFixed(2)} ${meta.unit}`;
    verdict.appendChild(tile('负向允许公差', lim(sweep.limitNegative), sweep.limitNegative !== null ? 'bad' : 'good'));
    verdict.appendChild(tile('正向允许公差', lim(sweep.limitPositive), sweep.limitPositive !== null ? 'bad' : 'good'));
    verdict.appendChild(tile('零扰动轴上 RMS', `${sweep.nominalAxis.toFixed(4)} mm`, sweep.nominalAxis < CRITERION_MM ? 'good' : 'warn'));
    verdict.appendChild(tile('零扰动边缘 RMS', `${sweep.nominalEdge.toFixed(4)} mm`, sweep.nominalEdge < CRITERION_MM ? 'good' : 'warn'));
  }

  function tile(k: string, v: string, cls: string) {
    return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: `v ${cls}`, style: { fontSize: '16px' } }, v));
  }

  async function runSweep() {
    if (cancelled) return;
    runBtn.disabled = true;
    sweepStatus.innerHTML = `<span class="spinner"></span> 正在扫描 ${TOL_PARAM_META[param].label}（17 个扰动点 × 轴上/边缘 × 5000 光线）…`;
    // yield to paint
    await new Promise((r) => setTimeout(r, 40));
    try {
      sweep = toleranceSweep(sys, role, param, undefined, { rays: 5000, criterionMm: CRITERION_MM });
      if (cancelled) return;
      renderSweepChart();
      const meta = TOL_PARAM_META[param];
      const lp = sweep.limitPositive, ln = sweep.limitNegative;
      const tolText = (lp === null && ln === null)
        ? `在 ±${meta.defaultRange[1]} ${meta.unit} 范围内星点 RMS 均未超过 ${CRITERION_MM} mm，公差宽松。`
        : `星点在 ${meta.label} 超过约 ${ln === null ? '—' : Math.abs(ln).toFixed(2)} / ${lp === null ? '—' : lp.toFixed(2)} ${meta.unit}（负/正）时明显变坏。`;
      sweepStatus.textContent = `扫描完成 · ${tolText}`;
      scheduleLive();
    } catch (err) {
      console.error(err);
      sweepStatus.textContent = '扫描失败：' + (err as Error).message;
    } finally {
      runBtn.disabled = false;
    }
  }

  function scheduleLive() {
    cancelAnimationFrame(liveRaf);
    liveRaf = requestAnimationFrame(() => {
      if (cancelled) return;
      try {
        const field = liveFieldIdx === 0 ? sys.fields[0]! : sys.fields[Math.min(2, sys.fields.length - 1)]!;
        const { result, stats } = toleranceSpot(sys, role, param, liveValue, { u: field.u, v: field.v }, 8000);
        spotPlot(liveCanvas, result, { color: '#b9a7ff', height: 240 });
        const shiftMm = Math.hypot(stats.centroidX, stats.centroidY);
        const shiftArcsec = (shiftMm / sys.targetEFL) * 206264.806;
        liveMeta.innerHTML =
          `扰动 ${liveValue.toFixed(2)} ${TOL_PARAM_META[param].unit} · 视场 ${field.label ?? ''}<br>` +
          `RMS <b style="color:#b9a7ff">${isFinite(stats.rms) ? stats.rms.toFixed(4) : '—'} mm</b>` +
          `（${isFinite(stats.rmsArcsec) ? stats.rmsArcsec.toFixed(1) : '—'}″）· 命中 ${(stats.hitRate * 100).toFixed(0)}%<br>` +
          `像点平移 ${shiftMm.toFixed(3)} mm（${shiftArcsec.toFixed(1)}″，相对探测器中心）`;
      } catch (err) {
        liveMeta.textContent = '预览失败：' + (err as Error).message;
      }
    });
  }

  runSweep();

  return { destroy: () => { cancelled = true; cancelAnimationFrame(liveRaf); } };
}
