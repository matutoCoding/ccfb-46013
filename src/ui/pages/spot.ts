// Page 4: 点列图与像差 — multi-field spot diagrams with statistics and the
// separated aberration views: coma vs field, astigmatism vs field, and the
// tangential/sagittal field-curvature curves.

import { h, clear } from '../dom';
import { lineChart, spotPlot } from '../plot';
import { store } from '../store';
import { traceBatchAuto, gpuStatus } from '../../gpu/webgpu';
import { analyzeAberrations, spotStats } from '../../core/analysis';

export function mount(root: HTMLElement): { destroy?: () => void } {
  let cancelled = false;
  const sys = store.current;
  const efl = sys.targetEFL;

  root.appendChild(h('div', { class: 'page-head' },
    h('h1', null, '点列图与像差分析'),
    h('p', null, '对每个视场追迹瞳孔光线，在焦平面形成点列图；最小二乘分解横向像差为离焦/像散/彗差/球差分量。下方三张图把彗差、像散、场曲按视场分开绘制。')));

  const raySel = h('select', { style: { width: '130px' } },
    h('option', { value: '2000' }, '2,000 光线'),
    h('option', { value: '8000', selected: true }, '8,000 光线'),
    h('option', { value: '20000' }, '20,000 光线'),
    h('option', { value: '50000' }, '50,000 光线'),
  ) as HTMLSelectElement;
  const backendInfo = h('span', { class: 'badge' }, gpuStatus().ready ? 'WebGPU 就绪' : (gpuStatus().supported ? 'WebGPU 初始化中…' : 'CPU 追迹'));
  const runBtn = h('button', { class: 'btn primary' }, '▶ 重新追迹') as HTMLButtonElement;
  const statusLine = h('div', { class: 'muted', style: { fontSize: '12.5px', minHeight: '20px' } }, '准备追迹…');

  const toolbar = h('div', { class: 'card', style: { marginBottom: '14px', display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' } },
    h('label', { class: 'check' }, '每视场光线数', raySel),
    backendInfo,
    runBtn,
    h('div', { class: 'header-spacer' }),
    statusLine,
  );
  root.appendChild(toolbar);

  const spotGrid = h('div', { class: 'spot-grid' });
  root.appendChild(spotGrid);

  const abCard = h('div', { class: 'card', style: { marginTop: '16px' } });
  abCard.appendChild(h('h2', null, '像差随视场分离曲线', h('span', { class: 'tag' }, 'Seidel 分解')));
  const abStatus = h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px' } }, '正在计算像差曲线（CPU 参考核）…');
  abCard.appendChild(abStatus);
  const chartGrid = h('div', { class: 'grid cols-3' });
  abCard.appendChild(chartGrid);
  const seidelTableWrap = h('div', { class: 'table-wrap', style: { marginTop: '12px' } });
  abCard.appendChild(seidelTableWrap);
  root.appendChild(abCard);

  const lambdaMm = sys.wavelengthNm / 1e6;
  const airyMm = 1.22 * lambdaMm * efl / (2 * sys.pupilRadius);

  async function runSpots() {
    const rays = Number(raySel.value);
    clear(spotGrid);
    runBtn.disabled = true;
    const cells: Array<{ canvas: HTMLCanvasElement; meta: HTMLElement }> = [];
    for (const f of sys.fields) {
      const cell = h('div', { class: 'spot-cell' });
      const title = h('div', { class: 'spot-title' },
        h('span', null, f.label ?? `视场 ${f.u}/${f.v}°`),
        h('span', { class: 'faint', style: { fontSize: '10.5px' } }, `${Math.hypot(f.u, f.v).toFixed(2)}°`));
      const canvas = h('canvas') as HTMLCanvasElement;
      const meta = h('div', { class: 'spot-meta' }, '追迹中…');
      cell.appendChild(title); cell.appendChild(canvas); cell.appendChild(meta);
      spotGrid.appendChild(cell);
      cells.push({ canvas, meta });
    }

    let anyGpu = false;
    for (let fi = 0; fi < sys.fields.length; fi++) {
      if (cancelled) return;
      const f = sys.fields[fi]!;
      statusLine.textContent = `追迹视场 ${f.label ?? `${f.u},${f.v}`}（${rays.toLocaleString()} 光线）…`;
      const res = await traceBatchAuto(sys, { count: rays, pattern: 'disk', seed: 100 + fi, fieldU: f.u, fieldV: f.v });
      if (res.backend === 'webgpu') anyGpu = true;
      if (cancelled) return;
      const st = spotStats(res, efl);
      const c = cells[fi]!;
      spotPlot(c.canvas, res, { airYRadiusMm: airyMm, color: fi === 0 ? '#8ff0c0' : '#6fe3ff' });
      c.meta.innerHTML =
        `命中 ${st.n}/${res.count}（${(st.hitRate * 100).toFixed(1)}%）<br>` +
        `RMS <b style="color:#5ec8ff">${isFinite(st.rms) ? st.rms.toFixed(4) : '—'} mm</b>` +
        ` = ${isFinite(st.rmsArcsec) ? st.rmsArcsec.toFixed(1) : '—'}″<br>` +
        `GEO ${isFinite(st.geo) ? st.geo.toFixed(3) : '—'} mm · EE80 ${isFinite(st.ee80) ? st.ee80.toFixed(3) : '—'} mm<br>` +
        `<span style="color:#ffc857">黄圈 = 衍射艾里半径 ${(airyMm * 1000).toFixed(1)} µm</span>`;
    }
    backendInfo.className = `badge ${anyGpu || gpuStatus().ready ? 'gpu' : 'cpu'}`;
    backendInfo.textContent = anyGpu ? 'WebGPU WGSL 追迹' : (gpuStatus().ready ? 'WebGPU 就绪' : 'CPU 追迹');
    statusLine.textContent = `点列图完成 · 后端 ${anyGpu ? 'WebGPU' : 'CPU'} · 艾里半径 ${(airyMm * 1000).toFixed(2)} µm`;
    runBtn.disabled = false;
  }

  async function runAberrations() {
    try {
      await new Promise((r) => setTimeout(r, 30));
      const rep = analyzeAberrations(sys, { raysPerField: 6000, sweepPoints: 9, seed: 21 });
      if (cancelled) return;
      abStatus.textContent = `基于 ${rep.fields.length} 个预设视场 + ${rep.sweep.length} 点视场扫描的最小二乘分解（CPU 参考核）。`;
      clear(chartGrid);

      const sweep = rep.sweep;
      const angX = { xLabel: '视场角 (°)', xFormat: (v: number) => v.toFixed(2) };

      const c1 = h('div', { class: 'spot-cell' });
      c1.appendChild(h('div', { class: 'spot-title' }, '彗差 Coma', h('span', { class: 'faint' }, '∝ 视场')));
      const cv1 = h('canvas', { class: 'chart-canvas' }) as HTMLCanvasElement;
      c1.appendChild(cv1);
      chartGrid.appendChild(c1);
      lineChart(cv1, {
        ...angX, yLabel: '彗差系数 (mm)', height: 230,
        series: [{ label: '|Coma|', color: '#e8c87a', points: sweep.map((p) => ({ x: p.angleDeg, y: p.comaMm })), markers: true, width: 2.2 }],
      });

      const c2 = h('div', { class: 'spot-cell' });
      c2.appendChild(h('div', { class: 'spot-title' }, '像散 Astigmatism', h('span', { class: 'faint' }, 'T/S 分离')));
      const cv2 = h('canvas', { class: 'chart-canvas' }) as HTMLCanvasElement;
      c2.appendChild(cv2);
      chartGrid.appendChild(c2);
      lineChart(cv2, {
        ...angX, yLabel: '像散系数 (mm)', height: 230,
        series: [
          { label: '|Astig|', color: '#b9a7ff', points: sweep.map((p) => ({ x: p.angleDeg, y: p.astigMm })), markers: true, width: 2.2 },
          { label: 'T/S 焦差', color: '#7c9cff', points: sweep.map((p) => ({ x: p.angleDeg, y: p.tsSep })), dash: [5, 4], width: 1.6 },
        ],
      });

      const c3 = h('div', { class: 'spot-cell' });
      c3.appendChild(h('div', { class: 'spot-title' }, '场曲 Field Curvature', h('span', { class: 'faint' }, 'T / S 焦面')));
      const cv3 = h('canvas', { class: 'chart-canvas' }) as HTMLCanvasElement;
      c3.appendChild(cv3);
      chartGrid.appendChild(c3);
      lineChart(cv3, {
        ...angX, yLabel: '焦点偏移 (mm)', height: 230,
        series: [
          { label: '最佳焦点', color: '#57e39a', points: sweep.map((p) => ({ x: p.angleDeg, y: p.focusShift })), markers: true, width: 2.2 },
          { label: '切向 T', color: '#5ec8ff', points: sweep.map((p) => ({ x: p.angleDeg, y: p.focusShift + p.tsSep / 2 })), width: 1.6 },
          { label: '弧矢 S', color: '#ff9d6b', points: sweep.map((p) => ({ x: p.angleDeg, y: p.focusShift - p.tsSep / 2 })), width: 1.6 },
        ],
      });

      clear(seidelTableWrap);
      seidelTableWrap.appendChild(h('table', { class: 'data' },
        h('thead', null, h('tr', null,
          h('th', null, '视场'), h('th', null, 'RMS (mm)'), h('th', null, 'RMS (″)'),
          h('th', null, '球差'), h('th', null, '彗差 |C|'), h('th', null, '像散 |A|'),
          h('th', null, '离焦'), h('th', null, '拟合残差'))),
        h('tbody', null, ...rep.fields.map((fa) => h('tr', null,
          h('td', null, fa.field.label ?? `${fa.field.u},${fa.field.v}°`),
          h('td', { class: 'num mono' }, isFinite(fa.stats.rms) ? fa.stats.rms.toFixed(4) : '—'),
          h('td', { class: 'num mono' }, isFinite(fa.stats.rmsArcsec) ? fa.stats.rmsArcsec.toFixed(1) : '—'),
          h('td', { class: 'num mono' }, fa.seidel.spherical.toFixed(4)),
          h('td', { class: 'num mono', style: { color: '#e8c87a' } }, fa.seidel.comaMag.toFixed(4)),
          h('td', { class: 'num mono', style: { color: '#b9a7ff' } }, fa.seidel.astigMag.toFixed(4)),
          h('td', { class: 'num mono' }, fa.seidel.defocus.toFixed(4)),
          h('td', { class: 'num mono faint' }, fa.seidel.residualRms.toFixed(4)),
        ))),
      ));
    } catch (err) {
      console.error(err);
      abStatus.textContent = '像差计算失败：' + (err as Error).message;
    }
  }

  async function runAll() {
    runSpots();
    runAberrations();
  }

  runBtn.addEventListener('click', () => { runSpots(); runAberrations(); });
  runAll();

  return {
    destroy: () => { cancelled = true; },
  };
}
