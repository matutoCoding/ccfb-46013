// WebGPU runner for the WGSL ray-trace kernel, with automatic CPU fallback.
// The public `traceBatchAuto` returns the same BatchTraceResult shape as the
// CPU kernel so pages are backend-agnostic.

/// <reference types="@webgpu/types" />

import type { BatchTraceOptions, BatchTraceResult, OpticalSystem } from '../core/types';
import { RayStatus } from '../core/types';
import { createEngine, traceBatch } from '../core/trace';
import { RAYTRACE_WGSL } from './raytrace-wgsl';

export type Backend = 'webgpu' | 'cpu';

let gpuDevice: GPUDevice | null = null;
let gpuInitTried = false;
let shaderModule: GPUShaderModule | null = null;
let pipeline: GPUComputePipeline | null = null;
let initPromise: Promise<GPUDevice | null> | null = null;

export function webgpuSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.gpu;
}

export async function initGpu(): Promise<GPUDevice | null> {
  if (gpuDevice) return gpuDevice;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!webgpuSupported()) return null;
    try {
      const adapter = await navigator.gpu!.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      device.lost.then((info) => {
        console.warn('[WebGPU] device lost:', info.message);
        gpuDevice = null;
      });
      gpuDevice = device;
      gpuInitTried = true;
      shaderModule = device.createShaderModule({ code: RAYTRACE_WGSL });
      const info = await shaderModule.getCompilationInfo();
      const errors = info.messages.filter((m) => m.type === 'error');
      if (errors.length) {
        console.error('[WGSL] compilation errors:', errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('\n'));
        gpuDevice = null;
        return null;
      }
      pipeline = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: shaderModule, entryPoint: 'main' },
      });
      return device;
    } catch (err) {
      console.warn('[WebGPU] init failed, using CPU fallback:', err);
      return null;
    }
  })();
  return initPromise;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

/** Run the batch tracer on WebGPU. Throws if GPU unavailable/fails. */
export async function gpuTraceBatch(sys: OpticalSystem, opts: BatchTraceOptions): Promise<BatchTraceResult> {
  const device = await initGpu();
  if (!device || !pipeline) throw new Error('WebGPU device/pipeline unavailable');

  const t0 = nowMs();
  const e = createEngine(sys);
  const count = Math.max(1, opts.count | 0);
  const pattern = opts.pattern ?? 'disk';
  const fieldU = (opts.fieldU ?? 0) * Math.PI / 180;
  const fieldV = (opts.fieldV ?? 0) * Math.PI / 180;
  const focusShift = opts.focusShift ?? 0;
  const gridN = opts.gridN ?? Math.ceil(Math.sqrt(count));
  const seed = opts.seed ?? 12345;

  let dx = e.sysAxis[0] + e.sysU[0] * Math.tan(fieldU) + e.sysV[0] * Math.tan(fieldV);
  let dy = e.sysAxis[1] + e.sysU[1] * Math.tan(fieldU) + e.sysV[1] * Math.tan(fieldV);
  let dz = e.sysAxis[2] + e.sysU[2] * Math.tan(fieldU) + e.sysV[2] * Math.tan(fieldV);
  const dl = Math.hypot(dx, dy, dz) || 1;
  dx /= dl; dy /= dl; dz /= dl;

  // ---- surface buffer: 24 floats per surface (6 vec4) ----
  const surfData = new Float32Array(e.surfaces.length * 24);
  const KIND = { mirror: 0, refractor: 1, detector: 2 } as const;
  e.surfaces.forEach((s, i) => {
    const o = i * 24;
    let cx = s.cx, cy = s.cy, cz = s.cz;
    if (s.kind === 'detector' && focusShift !== 0) {
      cx += s.ax * focusShift; cy += s.ay * focusShift; cz += s.az * focusShift;
    }
    const R = isFinite(s.R) ? s.R : 1e30;
    const asp = s.asph ?? [];
    surfData[o + 0] = cx; surfData[o + 1] = cy; surfData[o + 2] = cz; surfData[o + 3] = KIND[s.kind];
    surfData[o + 4] = s.ax; surfData[o + 5] = s.ay; surfData[o + 6] = s.az; surfData[o + 7] = R;
    surfData[o + 8] = s.ux; surfData[o + 9] = s.uy; surfData[o + 10] = s.uz; surfData[o + 11] = s.diam;
    surfData[o + 12] = s.vx; surfData[o + 13] = s.vy; surfData[o + 14] = s.vz; surfData[o + 15] = s.obsc;
    surfData[o + 16] = s.K; surfData[o + 17] = s.asph ? s.asph.length : 0;
    surfData[o + 18] = s.nBefore; surfData[o + 19] = s.nAfter;
    surfData[o + 20] = asp[0] ?? 0; surfData[o + 21] = asp[1] ?? 0;
    surfData[o + 22] = asp[2] ?? 0; surfData[o + 23] = asp[3] ?? 0;
  });

  const paramData = new Float32Array(20);
  paramData[0] = count;
  paramData[1] = pattern === 'grid' ? 1 : 0;
  paramData[2] = gridN;
  paramData[3] = seed >>> 0;
  paramData[4] = dx; paramData[5] = dy; paramData[6] = dz; paramData[7] = e.pupilRadius;
  paramData[8] = e.pupilCenter[0]; paramData[9] = e.pupilCenter[1]; paramData[10] = e.pupilCenter[2]; paramData[11] = 0;
  paramData[12] = e.pupilU[0]; paramData[13] = e.pupilU[1]; paramData[14] = e.pupilU[2]; paramData[15] = 0;
  paramData[16] = e.pupilV[0]; paramData[17] = e.pupilV[1]; paramData[18] = e.pupilV[2]; paramData[19] = 0;

  const surfBuffer = device.createBuffer({ size: surfData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const paramBuffer = device.createBuffer({ size: paramData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const resultBytes = count * 12 * 4;
  const resultBuffer = device.createBuffer({ size: resultBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const staging = device.createBuffer({ size: resultBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  device.queue.writeBuffer(surfBuffer, 0, surfData);
  device.queue.writeBuffer(paramBuffer, 0, paramData);

  const bindGroup = device.createBindGroup({
    layout: pipeline!.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramBuffer } },
      { binding: 1, resource: { buffer: surfBuffer } },
      { binding: 2, resource: { buffer: resultBuffer } },
    ],
  });

  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline!);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(count / 64));
  pass.end();
  encoder.copyBufferToBuffer(resultBuffer, 0, staging, 0, resultBytes);
  device.queue.submit([encoder.finish()]);

  await staging.mapAsync(GPUMapMode.READ);
  const raw = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  surfBuffer.destroy(); paramBuffer.destroy(); resultBuffer.destroy(); staging.destroy();

  const px = new Float64Array(count), py = new Float64Array(count), pz = new Float64Array(count);
  const ix = new Float64Array(count), iy = new Float64Array(count);
  const pu = new Float32Array(count), pv = new Float32Array(count);
  const status = new Uint8Array(count);
  const bounces = new Uint8Array(count);
  let hitCount = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 12; // RayResult = 3 x vec4 (p, img, meta)
    const st = Math.round(raw[o + 3]!); // p.w = status
    status[i] = st as number;
    bounces[i] = Math.round(raw[o + 8]!); // meta.x = bounces
    pu[i] = raw[o + 6]!; // img.z = pupil U
    pv[i] = raw[o + 7]!; // img.w = pupil V
    if (st === RayStatus.DETECTOR) {
      hitCount++;
      px[i] = raw[o + 0]!; py[i] = raw[o + 1]!; pz[i] = raw[o + 2]!;
      ix[i] = raw[o + 4]!; iy[i] = raw[o + 5]!;
    } else { ix[i] = NaN; iy[i] = NaN; }
  }

  return {
    count, hitCount, px, py, pz, ix, iy, pu, pv, status, bounces,
    elapsedMs: nowMs() - t0,
    backend: 'webgpu',
  };
}

let gpuEnabled = true;

/**
 * Backend-agnostic batch trace: uses WebGPU when initialised/available and the
 * GPU kernel compiles; otherwise the allocation-free CPU kernel. Set
 * `forceCpu` for the parity check / benchmark comparison.
 */
export async function traceBatchAuto(sys: OpticalSystem, opts: BatchTraceOptions & { forceCpu?: boolean }): Promise<BatchTraceResult> {
  if (!opts.forceCpu && gpuEnabled && webgpuSupported()) {
    try {
      return await gpuTraceBatch(sys, opts);
    } catch (err) {
      console.warn('[trace] WebGPU trace failed, falling back to CPU:', err);
      gpuEnabled = false;
    }
  }
  return traceBatch(sys, opts);
}

export function gpuStatus(): { supported: boolean; ready: boolean; tried: boolean } {
  return { supported: webgpuSupported(), ready: !!gpuDevice && !!pipeline, tried: gpuInitTried };
}

/** Small CPU-vs-GPU parity check on a deterministic grid; returns max image diff (mm). */
export async function gpuCpuParity(sys: OpticalSystem, gridN = 16): Promise<{ maxDiff: number; gpuHits: number; cpuHits: number }> {
  const opts: BatchTraceOptions = { count: gridN * gridN, pattern: 'grid', gridN, seed: 1, fieldU: 0.1, fieldV: 0 };
  const g = await gpuTraceBatch(sys, opts);
  const c = traceBatch(sys, opts);
  let maxDiff = 0;
  for (let i = 0; i < g.count; i++) {
    if (g.status[i] === RayStatus.DETECTOR && c.status[i] === RayStatus.DETECTOR) {
      maxDiff = Math.max(maxDiff, Math.hypot(g.ix[i]! - c.ix[i]!, g.iy[i]! - c.iy[i]!));
    }
  }
  return { maxDiff, gpuHits: g.hitCount, cpuHits: c.hitCount };
}
