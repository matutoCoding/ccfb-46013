// Validate the WGSL kernel in a real Chrome WebGPU via CDP: import the Vite-
// transformed shader module, request a device, compile the shader and create
// the compute pipeline. Reports any WGSL compile errors.
const CDP = `http://127.0.0.1:${process.env.CDP_PORT ?? '9222'}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitDevtools(retries = 40) {
  for (let i = 0; i < retries; i++) {
    try { return await fetch(`${CDP}/json/version`).then((r) => r.json()); } catch { await sleep(250); }
  }
  throw new Error('CDP not reachable');
}

async function main() {
  await waitDevtools();
  const DEV = 'http://127.0.0.1:5180';
  const tab = await fetch(`${CDP}/json/new?${encodeURIComponent(DEV + '/')}`, { method: 'PUT' }).then((r) => r.json());
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });
  let id = 0; const pending = new Map();
  const logs = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.push('EXC: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const mid = ++id; pending.set(mid, { resolve, reject }); ws.send(JSON.stringify({ id: mid, method, params })); });
  await send('Runtime.enable');

  const expr = `(async () => {
    const out = { gpu: !!navigator.gpu, adapter: false, device: false, compile: null, pipeline: null, error: null };
    try {
      if (!navigator.gpu) return out;
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      out.adapter = !!adapter;
      if (!adapter) return out;
      const device = await adapter.requestDevice();
      out.device = true;
      const mod = await import('http://127.0.0.1:5180/src/gpu/raytrace-wgsl.ts');
      const code = mod.RAYTRACE_WGSL;
      const shader = device.createShaderModule({ code });
      const info = await shader.getCompilationInfo();
      out.compile = info.messages.map(m => ({ type: m.type, line: m.lineNum, pos: m.linePos, msg: m.message }));
      const errs = info.messages.filter(m => m.type === 'error');
      if (errs.length === 0) {
        try {
          const pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: shader, entryPoint: 'main' } });
          out.pipeline = !!pipe;
        } catch (e) { out.pipelineError = String(e); }
      }
    } catch (e) { out.error = String(e && e.stack || e); }
    return out;
  })()`;
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 60000 });
  console.log(JSON.stringify(r.result.value, null, 2));
  if (r.exceptionDetails) console.log('EVAL EXC', JSON.stringify(r.exceptionDetails));
  console.log('--- page logs ---'); logs.forEach((l) => console.log(l.slice(0, 500)));
  ws.close();
  const v = r.result.value;
  const ok = v && v.gpu && v.device && (v.compile ?? []).every((m) => m.type !== 'error') && v.pipeline;
  console.log(ok ? '\nWGSL CHECK: OK' : '\nWGSL CHECK: INCONCLUSIVE/FAILED (see above)');
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
