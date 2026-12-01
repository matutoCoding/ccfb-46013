// Headless browser smoke test over CDP (Node 22 global WebSocket/fetch).
// Launches nothing itself; connect to a Chrome with --remote-debugging-port=9222.
// Walks every page, collects console errors / exceptions, and checks markers.

const BASE = 'http://127.0.0.1:4180';
const CDP = 'http://127.0.0.1:9222';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const errors = [];
const consoleErrors = [];

async function waitForDevtools(retries = 40) {
  for (let i = 0; i < retries; i++) {
    try {
      const v = await fetch(`${CDP}/json/version`).then((r) => r.json());
      return v;
    } catch { await sleep(250); }
  }
  throw new Error('Chrome DevTools endpoint not reachable');
}

async function newTab(url) {
  // Chrome expects PUT/GET /json/new?<url>
  let res;
  try {
    res = await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  } catch {
    res = await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`);
  }
  if (!res.ok) throw new Error('new tab failed ' + res.status);
  return res.json();
}

function cdp(ws) {
  let id = 0;
  const pending = new Map();
  const handlers = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
    } else if (msg.method) {
      for (const h of handlers) h(msg);
    }
  });
  return {
    send(method, params = {}) {
      const mid = ++id;
      return new Promise((resolve, reject) => {
        pending.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    },
    on(h) { handlers.push(h); },
  };
}

async function evalJs(c, expression) {
  const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval exception: ' + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
  return r.result.value;
}

async function nonBlankCanvas(c, selector) {
  return evalJs(c, `(() => {
    const cv = document.querySelector(${JSON.stringify(selector)});
    if (!cv) return { found: false };
    const ctx = cv.getContext('2d');
    const w = cv.width, h = cv.height;
    if (!w || !h) return { found: true, w, h, nonZero: 0 };
    const d = ctx.getImageData(0, 0, w, h).data;
    let nz = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] || d[i+1] || d[i+2]) nz++; }
    return { found: true, w, h, nonZero: nz, total: w*h };
  })()`);
}

async function gotoHash(c, hash, waitMs) {
  await evalJs(c, `location.hash = ${JSON.stringify(hash)}`);
  await sleep(waitMs);
}

async function main() {
  await waitForDevtools();
  const tab = await newTab(`${BASE}/#/tube`);
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });
  const c = cdp(ws);
  c.on((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push('EXCEPTION: ' + (d.exception?.description ?? d.text));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ');
      consoleErrors.push(text);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      consoleErrors.push('LOG: ' + msg.params.entry.text);
    }
  });
  await c.send('Runtime.enable');
  await c.send('Log.enable');
  await c.send('Page.enable');
  await sleep(3500);

  const tube = await evalJs(c, `JSON.stringify({
    hash: location.hash, h1: document.querySelector('h1')?.textContent,
    configCards: document.querySelectorAll('.config-card').length,
    checkLines: document.querySelectorAll('.check-line').length,
    designOptions: document.querySelectorAll('#app header select').length,
    navTabs: document.querySelectorAll('.nav-tab').length,
    bodyChars: document.body.innerText.length,
    eflBadge: document.getElementById('efl-badge')?.textContent ?? null
  })`);
  console.log('TUBE   ', tube);

  await gotoHash(c, '#/elements', 1500);
  const elements = await evalJs(c, `JSON.stringify({
    rows: document.querySelectorAll('table.data tbody tr').length,
    inputs: document.querySelectorAll('table.data input').length,
    aspCards: document.querySelectorAll('.card .card').length,
    eflBadge: document.getElementById('efl-badge')?.textContent ?? null
  })`);
  console.log('ELEMENTS', elements);

  await gotoHash(c, '#/layout', 3500);
  const layoutCanvas = await nonBlankCanvas(c, '.canvas-frame canvas');
  const layoutInfo = await evalJs(c, `JSON.stringify({ handles: document.querySelectorAll('.canvas-frame canvas').length, overlay: document.querySelector('.canvas-overlay')?.textContent })`);
  console.log('LAYOUT ', layoutInfo, 'canvas=', JSON.stringify(layoutCanvas));

  await gotoHash(c, '#/spot', 9000);
  const spot = await evalJs(c, `JSON.stringify({
    spotCells: document.querySelectorAll('.spot-grid .spot-cell canvas').length,
    chartCanvases: document.querySelectorAll('.chart-canvas').length,
    metaWithRms: Array.from(document.querySelectorAll('.spot-meta')).filter(m => m.textContent.includes('RMS')).length,
    tableRows: document.querySelectorAll('table.data tbody tr').length,
    status: document.querySelector('main .card .muted')?.textContent?.slice(0, 120)
  })`);
  console.log('SPOT   ', spot);
  const spotChart = await nonBlankCanvas(c, '.chart-canvas');
  console.log('SPOTCHART', JSON.stringify(spotChart));

  await gotoHash(c, '#/star', 6000);
  const star = await evalJs(c, `JSON.stringify({
    tiles: document.querySelectorAll('.stat-tiles .stat').length,
    stripCanvases: document.querySelectorAll('.spot-grid canvas').length,
    tileText: document.querySelector('.stat-tiles')?.textContent?.replace(/\\s+/g,' ').slice(0, 200)
  })`);
  console.log('STAR   ', star);
  const starCanvas = await nonBlankCanvas(c, '.canvas-frame canvas');
  console.log('STARPSF', JSON.stringify(starCanvas));

  await gotoHash(c, '#/foucault', 4000);
  const fouc = await evalJs(c, `JSON.stringify({
    presets: document.querySelectorAll('.pill-row .btn').length,
    sliders: document.querySelectorAll('input[type=range]').length,
    simCanvas: (() => { const cv = document.querySelector('.canvas-frame canvas'); return cv ? { w: cv.width, h: cv.height } : null; })(),
    meta: document.querySelector('.stat-tiles')?.textContent?.replace(/\\s+/g,' ').slice(0, 160)
  })`);
  console.log('FOUCAULT', fouc);
  const foucCanvas = await nonBlankCanvas(c, '.canvas-frame canvas');
  console.log('FOUCCANVAS', JSON.stringify(foucCanvas));

  await gotoHash(c, '#/tolerance', 8000);
  const tol = await evalJs(c, `JSON.stringify({
    sliders: document.querySelectorAll('input[type=range]').length,
    verdictTiles: document.querySelectorAll('.stat-tiles .stat').length,
    status: document.querySelector('main .card .muted')?.textContent?.slice(0, 200),
    liveMeta: document.querySelector('.spot-meta')?.textContent?.replace(/\\s+/g,' ').slice(0, 160)
  })`);
  console.log('TOL    ', tol);
  const tolChart = await nonBlankCanvas(c, '.chart-canvas');
  console.log('TOLCHART', JSON.stringify(tolChart));

  // exercise the self-check modal: open it and RUN the 1M-ray benchmark
  await evalJs(c, `Array.from(document.querySelectorAll('header button')).find(b => b.textContent.includes('自检'))?.click()`);
  await sleep(800);
  await evalJs(c, `Array.from(document.querySelectorAll('.modal button')).find(b => b.textContent.includes('运行完整自检'))?.click()`);
  // wait for the benchmark line to finish (GPU or CPU, up to ~40s)
  let modalText = '';
  for (let w = 0; w < 80; w++) {
    await sleep(500);
    modalText = await evalJs(c, `document.querySelector('.modal')?.textContent?.replace(/\\s+/g,' ') ?? ''`);
    if (modalText.includes('rays/s') || modalText.includes('自检失败')) break;
  }
  const modalInfo = await evalJs(c, `JSON.stringify({ modal: !!document.querySelector('.modal'), checks: document.querySelectorAll('.modal .check-line').length, text: (document.querySelector('.modal')?.textContent?.replace(/\\s+/g,' ').slice(0, 600) ?? '') })`);
  console.log('MODAL  ', modalInfo);
  await evalJs(c, `document.querySelector('.modal .close-x')?.click()`);
  await sleep(300);

  console.log('\n--- console errors (' + consoleErrors.length + ') ---');
  for (const e of consoleErrors.slice(0, 20)) console.log('  CE:', e.slice(0, 300));
  console.log('--- exceptions (' + errors.length + ') ---');
  for (const e of errors.slice(0, 20)) console.log('  EX:', e.slice(0, 500));

  ws.close();
  const ignored = (e) => e.includes('WebGPU') || e.includes('GPU') || e.includes('favicon') || e.includes('Failed to load resource');
  const failed = errors.length > 0 || consoleErrors.some((e) => !ignored(e));
  console.log(failed ? '\nSMOKE RESULT: FAIL' : '\nSMOKE RESULT: OK (no fatal errors)');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('SMOKE HARNESS ERROR', e); process.exit(2); });
