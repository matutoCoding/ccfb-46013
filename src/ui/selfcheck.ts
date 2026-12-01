// In-app acceptance panel: paraxial-vs-analytic error for all three built-in
// designs and a live 1,000,000-ray timing on the active backend (WebGPU or CPU).

import { h, modal } from './dom';
import { BUILTIN_DESIGNS } from '../core/designs';
import { paraxialReport } from '../core/paraxial';
import { traceBatchAuto, gpuStatus, initGpu } from '../gpu/webgpu';
import { NEWTONIAN_200F5 } from '../core/designs';

export function openSelfCheck(): void {
  const content = h('div');

  const reportLines = h('div');
  content.appendChild(h('h3', { style: { margin: '4px 0 8px', fontSize: '14px' } }, '① 近轴焦距 vs 解析公式（阈值 0.01%）'));
  content.appendChild(reportLines);

  content.appendChild(h('h3', { style: { margin: '16px 0 8px', fontSize: '14px' } }, '② 一百万条光线追迹性能（阈值 3000 ms）'));
  const benchLine = h('div', { class: 'check-line' }, h('span', null, '尚未运行'));
  content.appendChild(benchLine);
  const benchDetail = h('div', { class: 'muted mono', style: { fontSize: '11.5px', marginTop: '6px' } });
  content.appendChild(benchDetail);

  const runBtn = h('button', { class: 'btn primary', style: { marginTop: '14px' } }, '运行完整自检') as HTMLButtonElement;
  content.appendChild(runBtn);

  const close = modal('精度与性能自检', content);

  function renderParaxial() {
    reportLines.innerHTML = '';
    for (const d of BUILTIN_DESIGNS) {
      const r = paraxialReport(d);
      const ok = r.relError < 1e-4;
      reportLines.appendChild(h('div', { class: 'check-line' },
        h('span', null, `${d.name.split(' ')[0]} · f_近轴=${r.efl.toFixed(3)} / f_解析=${r.analytic.toFixed(3)} mm`),
        h('span', { class: ok ? 'ok' : 'no' }, `${(r.relError * 100).toExponential(2)}% ${ok ? '✓' : '✗'}`)));
    }
  }
  renderParaxial();

  runBtn.addEventListener('click', async () => {
    runBtn.disabled = true;
    runBtn.textContent = '自检中…（百万光线）';
    benchLine.innerHTML = '<span class="spinner"></span> 正在追迹 1,000,000 条光线…';
    benchDetail.textContent = '';
    // let the spinner paint
    await new Promise((r) => setTimeout(r, 60));
    try {
      await initGpu();
      const status = gpuStatus();
      const t0 = performance.now();
      const res = await traceBatchAuto(NEWTONIAN_200F5, { count: 1_000_000, pattern: 'disk', seed: 42 });
      const wall = performance.now() - t0;
      const ms = res.elapsedMs;
      const ok = ms < 3000;
      const rps = Math.round((1_000_000 / ms) * 1000);
      benchLine.innerHTML = '';
      benchLine.appendChild(h('span', null, `后端 ${res.backend === 'webgpu' ? 'WebGPU/WGSL' : 'CPU 标量核'} · 内核 ${ms.toFixed(0)} ms · 墙钟 ${wall.toFixed(0)} ms · ${rps.toLocaleString()} rays/s`));
      benchLine.appendChild(h('span', { class: ok ? 'ok' : 'no' }, ok ? '✓ < 3s' : '✗ 超 3s'));
      benchDetail.textContent =
        `命中探测器 ${res.hitCount.toLocaleString()}/1,000,000（${(res.hitCount / 10000).toFixed(2)}%，含副镜遮挡）。` +
        (status.supported ? ` WebGPU ${status.ready ? '设备就绪' : '不可用/未就绪，使用 CPU 回退'}。` : ' 当前浏览器不支持 WebGPU，使用 CPU 回退核（数学与 WGSL 同构）。');
    } catch (err) {
      benchLine.innerHTML = '';
      benchLine.appendChild(h('span', { class: 'no' }, '自检失败：' + (err as Error).message));
    } finally {
      runBtn.disabled = false;
      runBtn.textContent = '重新运行';
    }
  });

  // close modal when clicking the close button handled by modal(); also expose
  void close;
}
