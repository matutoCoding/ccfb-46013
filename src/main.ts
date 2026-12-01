// Telescope Optics Lab — application entry: shell, header controls, hash routing,
// boot (IndexedDB restore + WebGPU init).

import './styles.css';
import { h, clear, toast } from './ui/dom';
import { store, type PageId } from './ui/store';
import { initGpu, gpuStatus } from './gpu/webgpu';
import { openSelfCheck } from './ui/selfcheck';
import { downloadDesign, importDesignJson } from './core/storage';

import * as tubePage from './ui/pages/tube';
import * as elementsPage from './ui/pages/elements';
import * as layoutPage from './ui/pages/layout';
import * as spotPage from './ui/pages/spot';
import * as starPage from './ui/pages/star';
import * as foucaultPage from './ui/pages/foucault';
import * as tolerancePage from './ui/pages/tolerance';

const PAGES: Array<{ id: PageId; label: string; icon: string; mod: { mount: (r: HTMLElement) => unknown } }> = [
  { id: 'tube', label: '镜筒方案', icon: '🔭', mod: tubePage },
  { id: 'elements', label: '镜片参数', icon: '📐', mod: elementsPage },
  { id: 'layout', label: '光路图', icon: '〰️', mod: layoutPage },
  { id: 'spot', label: '点列图·像差', icon: '✨', mod: spotPage },
  { id: 'star', label: '星点模拟', icon: '💫', mod: starPage },
  { id: 'foucault', label: '磨镜检测', icon: '🪞', mod: foucaultPage },
  { id: 'tolerance', label: '公差分析', icon: '🎯', mod: tolerancePage },
];

const app = document.getElementById('app')!;

// ---------- Header ----------
const designSelect = h('select', {
  style: { width: 'min(300px, 42vw)' }, 'aria-label': '选择设计',
}) as HTMLSelectElement;

const waveSelect = h('select', { style: { width: '96px' }, 'aria-label': '波长' },
  h('option', { value: '486', selected: store.wavelengthNm === 486 }, '486 nm'),
  h('option', { value: '550', selected: store.wavelengthNm === 550 }, '550 nm'),
  h('option', { value: '656', selected: store.wavelengthNm === 656 }, '656 nm'),
) as HTMLSelectElement;
waveSelect.addEventListener('change', () => { store.setWavelength(Number(waveSelect.value)); toast(`设计波长切换为 ${waveSelect.value} nm`); });

const backendBadge = h('span', { class: 'badge' }, h('span', { class: 'dot' }), '后端检测中…');

const importInput = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } }) as HTMLInputElement;
importInput.addEventListener('change', () => {
  const f = importInput.files?.[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const sys = importDesignJson(String(reader.result));
      store.addImported(sys);
      toast(`已导入设计：${sys.name}`);
    } catch (err) {
      toast('导入失败：' + (err as Error).message);
    }
  };
  reader.readAsText(f);
  importInput.value = '';
});

const header = h('header', { class: 'app-header' },
  h('div', { class: 'brand' },
    h('span', { class: 'logo' }),
    h('div', null, '望远镜光学实验室', h('small', null, 'TELESCOPE OPTICS LAB · TS + WGSL + INDEXEDDB'))),
  h('div', { class: 'header-spacer' }),
  h('div', { class: 'header-controls' },
    h('label', { class: 'faint', style: { fontSize: '11.5px' } }, '设计', designSelect),
    h('label', { class: 'faint', style: { fontSize: '11.5px' } }, '波长', waveSelect),
    backendBadge,
    h('button', { class: 'btn sm', onClick: () => openSelfCheck() }, '🧪 精度/性能自检'),
    h('button', {
      class: 'btn sm primary', onClick: async () => {
        const saved = await store.saveCurrent();
        toast(`已保存到 IndexedDB：${saved.name}`);
      },
    }, '💾 保存'),
    h('button', { class: 'btn sm', onClick: () => downloadDesign(store.current) }, '⬇ JSON'),
    h('button', { class: 'btn sm', onClick: () => importInput.click() }, '⬆ 导入'),
    importInput,
  ),
);
app.appendChild(header);

// ---------- Nav ----------
const nav = h('nav', { class: 'nav-tabs' });
app.appendChild(nav);
const tabButtons = new Map<PageId, HTMLButtonElement>();
for (const p of PAGES) {
  const btn = h('button', {
    class: 'nav-tab',
    onClick: () => { if (location.hash !== `#/${p.id}`) location.hash = `#/${p.id}`; else route(); },
  }, h('span', { class: 'ico' }, p.icon), p.label) as HTMLButtonElement;
  tabButtons.set(p.id, btn);
  nav.appendChild(btn);
}

// ---------- Page host + footer ----------
const host = h('main', { class: 'page', id: 'page-host' });
app.appendChild(host);
app.appendChild(h('footer', { class: 'app-footer' },
  '反射望远镜光学设计与像质分析系统 · 光线追迹 WGSL compute（WebGPU）+ 同构 CPU 回退核 · 设计存储于 IndexedDB · ' +
  '三套内置 200mm 测试设计：牛顿 f/5、卡塞格林 f/10、施密特卡塞格林 f/10'));

// ---------- Routing ----------
let pageApi: { destroy?: () => void } | null = null;
let mountedId = '';

function currentPageId(): PageId {
  const h = location.hash.replace(/^#\//, '') as PageId;
  return PAGES.some((p) => p.id === h) ? h : 'tube';
}

function renderDesignSelect() {
  const prev = designSelect.value;
  clear(designSelect);
  for (const d of store.designs) {
    designSelect.appendChild(h('option', { value: d.id, selected: d.id === store.currentId },
      `${d.builtin ? '★ ' : '💾 '}${d.name}`));
  }
  if (store.designs.some((d) => d.id === prev)) designSelect.value = prev;
  designSelect.value = store.currentId;
}
designSelect.addEventListener('change', () => {
  store.selectDesign(designSelect.value);
  toast(`已切换设计：${store.current.name}`);
});

function route() {
  const id = currentPageId();
  store.page = id;
  for (const [pid, btn] of tabButtons) btn.classList.toggle('active', pid === id);
  if (pageApi?.destroy) { try { pageApi.destroy(); } catch (e) { console.warn(e); } }
  pageApi = null;
  clear(host);
  const def = PAGES.find((p) => p.id === id)!;
  try {
    const api = def.mod.mount(host) as { destroy?: () => void } | void;
    pageApi = (api ?? null) as { destroy?: () => void } | null;
  } catch (err) {
    console.error('page mount failed', err);
    host.appendChild(h('div', { class: 'card' }, h('h2', null, '页面加载失败'), h('pre', { class: 'bad-text', style: { whiteSpace: 'pre-wrap' } }, String(err))));
  }
  mountedId = store.currentId;
  renderDesignSelect();
  window.scrollTo({ top: 0 });
}

window.addEventListener('hashchange', route);

// ---------- Store reactions ----------
store.subscribe(() => {
  renderDesignSelect();
  if (store.currentId !== mountedId) {
    route();
  }
});

function updateBackendBadge() {
  const st = gpuStatus();
  store.backend = st.ready ? 'webgpu' : 'cpu';
  backendBadge.className = `badge ${st.ready ? 'gpu' : 'cpu'}`;
  clear(backendBadge);
  backendBadge.appendChild(h('span', { class: 'dot' }));
  backendBadge.appendChild(document.createTextNode(st.ready ? 'WebGPU · WGSL 就绪' : (st.supported ? 'WebGPU 初始化失败 · CPU 回退' : '无 WebGPU · CPU 核')));
}

// ---------- Boot ----------
(async function boot() {
  if (!location.hash) location.replace('#/tube');
  await store.init();
  renderDesignSelect();
  route();
  // Initialise WebGPU in the background; pages that trace will await it.
  initGpu().then((dev) => {
    updateBackendBadge();
    if (dev) console.log('[OpticsLab] WebGPU device ready; WGSL ray kernel compiled.');
  }).catch(() => updateBackendBadge());
  // Refresh badge once more after a tick (adapter may resolve slowly)
  setTimeout(updateBackendBadge, 1500);
})();
