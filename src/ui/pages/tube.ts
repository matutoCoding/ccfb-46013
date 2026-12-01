// Page 1: 镜筒方案 — configuration selection, tube specification, paraxial
// accuracy report and the IndexedDB design library.

import { h, clear, toast, slider, numberInput } from '../dom';
import { store } from '../store';
import { paraxialReport } from '../../core/paraxial';
import { saveDesign, deleteStoredDesign } from '../../core/storage';
import { downloadDesign } from '../../core/storage';
import type { ConfigKind } from '../../core/types';
import { BUILTIN_DESIGNS } from '../../core/designs';

function configSvg(kind: ConfigKind): string {
  const base = `viewBox="0 0 240 96" xmlns="http://www.w3.org/2000/svg"`;
  if (kind === 'newtonian') {
    return `<svg ${base}>
      <rect x="26" y="14" width="120" height="68" rx="6" fill="none" stroke="#3a4d68" stroke-width="2"/>
      <path d="M140 20 Q128 48 140 76" fill="none" stroke="#8fd0ff" stroke-width="3"/>
      <line x1="96" y1="30" x2="116" y2="50" stroke="#e8c87a" stroke-width="4" stroke-linecap="round"/>
      <line x1="116" y1="50" x2="196" y2="50" stroke="#5ec8ff" stroke-width="1.4" stroke-dasharray="4 3"/>
      <rect x="190" y="42" width="14" height="16" rx="2" fill="#7CFC9A" opacity=".85"/>
      <path d="M140 48 L100 48 M140 48 L104 30 M140 48 L104 66" stroke="#5ec8ff" stroke-width="1" opacity=".7"/>
      <text x="30" y="92" fill="#6b7d96" font-size="9">主镜</text><text x="86" y="26" fill="#e8c87a" font-size="9">45°副镜</text><text x="186" y="38" fill="#7CFC9A" font-size="9">焦面</text>
    </svg>`;
  }
  if (kind === 'cassegrain') {
    return `<svg ${base}>
      <rect x="40" y="30" width="150" height="36" rx="6" fill="none" stroke="#3a4d68" stroke-width="2"/>
      <path d="M182 24 Q196 48 182 72" fill="none" stroke="#8fd0ff" stroke-width="3"/>
      <circle cx="182" cy="48" r="7" fill="#0b0f16" stroke="#8fd0ff" stroke-width="1.5"/>
      <path d="M70 38 Q62 48 70 58" fill="none" stroke="#e8c87a" stroke-width="3"/>
      <line x1="182" y1="48" x2="222" y2="48" stroke="#5ec8ff" stroke-width="1.4" stroke-dasharray="4 3"/>
      <rect x="218" y="40" width="12" height="16" rx="2" fill="#7CFC9A" opacity=".85"/>
      <path d="M182 48 L74 44 M182 48 L74 52 M70 48 L220 48" stroke="#5ec8ff" stroke-width="1" opacity=".6"/>
      <text x="168" y="90" fill="#6b7d96" font-size="9">主镜+中孔</text><text x="52" y="30" fill="#e8c87a" font-size="9">双曲副镜</text><text x="214" y="36" fill="#7CFC9A" font-size="9">焦面</text>
    </svg>`;
  }
  return `<svg ${base}>
    <rect x="34" y="30" width="160" height="36" rx="6" fill="none" stroke="#3a4d68" stroke-width="2"/>
    <line x1="40" y1="22" x2="40" y2="74" stroke="#b9a7ff" stroke-width="4" stroke-linecap="round"/>
    <path d="M186 24 Q200 48 186 72" fill="none" stroke="#8fd0ff" stroke-width="3"/>
    <circle cx="186" cy="48" r="7" fill="#0b0f16" stroke="#8fd0ff" stroke-width="1.5"/>
    <path d="M86 38 Q78 48 86 58" fill="none" stroke="#e8c87a" stroke-width="3"/>
    <line x1="186" y1="48" x2="226" y2="48" stroke="#5ec8ff" stroke-width="1.4" stroke-dasharray="4 3"/>
    <rect x="222" y="40" width="12" height="16" rx="2" fill="#7CFC9A" opacity=".85"/>
    <path d="M40 48 L186 48 M186 48 L90 44 M186 48 L90 52" stroke="#5ec8ff" stroke-width="1" opacity=".6"/>
    <text x="20" y="18" fill="#b9a7ff" font-size="9">改正板</text><text x="166" y="90" fill="#6b7d96" font-size="9">球面主镜</text><text x="70" y="30" fill="#e8c87a" font-size="9">副镜</text>
  </svg>`;
}

const CONFIG_META: Array<{ kind: ConfigKind; name: string; en: string; desc: string; spec: string; designId: string }> = [
  {
    kind: 'newtonian', name: '牛顿式 Newtonian', en: 'Primary Paraboloid + Flat Fold',
    desc: '抛物面主镜 + 45° 平面副镜折转光路到侧面。结构最简单、无色差、价格低，轴外有固有彗差。',
    spec: '200mm · f/5 · EFL 1000mm · 4 叶支架',
    designId: 'builtin-newton-200f5',
  },
  {
    kind: 'cassegrain', name: '卡塞格林 Cassegrain', en: 'Parabolic Primary + Hyperbolic Secondary',
    desc: '抛物面主镜 + 双曲面凸副镜，光路折叠回主镜后方。长焦距短镜筒，轴上球差为零。',
    spec: '200mm · f/10 · EFL 2000mm · m=4',
    designId: 'builtin-cass-200f10',
  },
  {
    kind: 'sct', name: '施密特卡塞格林 SCT', en: 'Schmidt Corrector + Spherical Primary',
    desc: '前端 BK7 施密特改正板校正球面主镜球差，圆锥副镜折叠光路。商用施密特卡塞格林的经典结构。',
    spec: '200mm · f/10 · EFL 2000mm · 改正板 + m=5',
    designId: 'builtin-sct-200f10',
  },
];

export function mount(root: HTMLElement): { refresh?: () => void; destroy?: () => void } {
  let reportEl: HTMLElement | null = null;
  let libEl: HTMLElement | null = null;

  const head = h('div', { class: 'page-head' },
    h('h1', null, '镜筒方案'),
    h('p', null, '选择望远镜结构，设定镜筒尺寸与支架。三套内置测试设计均为 200mm 口径，参数可在「镜片参数」页继续编辑，拖动位置在「光路图」页实时重算。'),
  );
  root.appendChild(head);

  const configGrid = h('div', { class: 'config-cards' });
  root.appendChild(configGrid);

  const mainGrid = h('div', { class: 'grid cols-2', style: { marginTop: '14px' } });
  root.appendChild(mainGrid);

  // ---- tube editor card ----
  const tubeCard = h('div', { class: 'card' });
  tubeCard.appendChild(h('h2', null, '镜筒与挡光结构', h('span', { class: 'tag' }, 'Tube')));
  const tubeBody = h('div');
  tubeCard.appendChild(tubeBody);
  mainGrid.appendChild(tubeCard);

  // ---- accuracy card ----
  const accCard = h('div', { class: 'card' });
  accCard.appendChild(h('h2', null, '近轴焦距 · 解析公式校验', h('span', { class: 'tag' }, '< 0.01%')));
  reportEl = h('div');
  accCard.appendChild(reportEl);
  accCard.appendChild(h('div', { class: 'card-actions' },
    h('button', {
      class: 'btn primary', onClick: async () => {
        const saved = await store.saveCurrent();
        toast(`设计已存入 IndexedDB：${saved.name}`);
        renderLibrary();
      },
    }, '💾 保存设计到本地库'),
    h('button', { class: 'btn', onClick: () => { downloadDesign(store.current); toast('已导出 JSON 设计文件'); } }, '⬇ 导出 JSON'),
  ));
  mainGrid.appendChild(accCard);

  // ---- library card (full width) ----
  const libCard = h('div', { class: 'card', style: { marginTop: '14px' } });
  libCard.appendChild(h('h2', null, 'IndexedDB 设计库'));
  libCard.appendChild(h('p', { class: 'sub' }, '内置三套设计不可删除；你保存的设计（含编辑后的副本）持久化在浏览器 IndexedDB 中，刷新页面不丢失。'));
  libEl = h('div');
  libCard.appendChild(libEl);
  root.appendChild(libCard);

  function renderConfigCards() {
    clear(configGrid);
    for (const c of CONFIG_META) {
      const active = store.current.config === c.kind;
      const card = h('button', {
        class: `config-card${active ? ' active' : ''}`,
        onClick: () => {
          if (store.current.config !== c.kind) {
            store.selectDesign(c.designId);
            // full page refresh via router remount is triggered by currentId change
            location.hash = '#/tube';
            window.dispatchEvent(new CustomEvent('optics:design-changed'));
          }
        },
      },
        h('div', { html: configSvg(c.kind) }),
        h('div', { class: 'cc-name' }, c.name),
        h('div', { class: 'cc-en' }, c.en),
        h('div', { class: 'cc-desc' }, c.desc),
        h('div', { class: 'cc-spec' }, c.spec),
      );
      configGrid.appendChild(card);
    }
  }

  function renderTubeForm() {
    clear(tubeBody);
    const t = store.current.tube;
    tubeBody.appendChild(slider({
      label: '镜筒长度', min: 200, max: 1400, step: 5, value: t.length, unit: ' mm',
      onChange: (v) => store.mutate((s) => { s.tube.length = v; }),
    }));
    tubeBody.appendChild(slider({
      label: '镜筒内径', min: 180, max: 320, step: 2, value: t.innerDiameter, unit: ' mm',
      onChange: (v) => store.mutate((s) => { s.tube.innerDiameter = v; }),
    }));
    tubeBody.appendChild(slider({
      label: '支架叶片数（衍射蜘蛛纹）', min: 0, max: 4, step: 1, value: t.spiderVanes,
      onChange: (v) => store.mutate((s) => { s.tube.spiderVanes = v; }),
    }));
    if (t.spiderVanes > 0) {
      tubeBody.appendChild(slider({
        label: '叶片宽度', min: 0.5, max: 6, step: 0.1, value: t.spiderWidth, unit: ' mm',
        format: (v) => `${v.toFixed(1)} mm`,
        onChange: (v) => store.mutate((s) => { s.tube.spiderWidth = v; }),
      }));
    }
    const foc = h('div', { class: 'field' },
      h('label', null, '调焦座 / 镜筒说明'),
      h('input', {
        type: 'text', value: t.focuser ?? '',
        onInput: (e: Event) => store.mutate((s) => { s.tube.focuser = (e.target as HTMLInputElement).value; }),
      }),
    );
    tubeBody.appendChild(foc);
    tubeBody.appendChild(h('div', { class: 'kv', style: { marginTop: '6px' } },
      h('dt', null, '主镜口径'), h('dd', null, `Φ${store.current.pupilRadius * 2} mm`),
      h('dt', null, '设计波长'), h('dd', null, `${store.current.wavelengthNm} nm`),
      h('dt', null, '视场点数'), h('dd', null, `${store.current.fields.length} 个`),
    ));
  }

  function renderReport() {
    if (!reportEl) return;
    const r = paraxialReport(store.current);
    const ok = r.relError < 1e-4;
    clear(reportEl);
    reportEl.appendChild(h('div', { class: 'stat-tiles' },
      stat('近轴 EFL（追迹）', r.efl.toFixed(3), 'mm', 'good'),
      stat('解析公式 EFL', r.analytic.toFixed(3), 'mm', ''),
      stat('相对误差', `${(r.relError * 100).toExponential(2)}`, '%', ok ? 'good' : 'bad'),
    ));
    reportEl.appendChild(h('div', { class: 'check-line', style: { marginTop: '10px' } },
      h('span', null, r.formula), h('span', { class: ok ? 'ok' : 'no' }, ok ? '✓ < 0.01%' : '✗ 超标')));
    reportEl.appendChild(h('p', { class: 'muted mono', style: { fontSize: '11.5px', margin: '8px 0 0' } }, r.detail));
  }

  function stat(k: string, v: string, u: string, cls: string) {
    return h('div', { class: 'stat' }, h('div', { class: 'k' }, k),
      h('div', { class: `v ${cls}` }, v, h('span', { class: 'u' }, ` ${u}`)));
  }

  function renderLibrary() {
    if (!libEl) return;
    clear(libEl);
    const table = h('div', { class: 'table-wrap' },
      h('table', { class: 'data' },
        h('thead', null, h('tr', null,
          h('th', null, '设计'), h('th', null, '结构'), h('th', null, 'EFL'), h('th', null, '来源'), h('th', null, '操作'))),
        h('tbody', null,
          ...store.designs.map((d) => {
            const isCurrent = d.id === store.currentId;
            return h('tr', null,
              h('td', null, h('strong', null, d.name), h('div', { class: 'faint', style: { fontSize: '11px' } }, d.description.slice(0, 46) + '…')),
              h('td', null, CONFIG_META.find((c) => c.kind === d.config)?.name.split(' ')[0] ?? d.config),
              h('td', { class: 'num mono' }, `${d.targetEFL} mm`),
              h('td', null, d.builtin ? h('span', { class: 'badge' }, '内置') : h('span', { class: 'badge gpu' }, 'IndexedDB')),
              h('td', null, h('div', { class: 'row', style: { gap: '6px' } },
                h('button', {
                  class: `btn sm ${isCurrent ? 'active' : ''}`,
                  onClick: () => { store.selectDesign(d.id); window.dispatchEvent(new CustomEvent('optics:design-changed')); },
                }, isCurrent ? '当前' : '载入'),
                d.builtin ? null : h('button', {
                  class: 'btn sm danger',
                  onClick: async () => { await deleteStoredDesign(d.id); await store.removeStored(d.id); renderLibrary(); toast('已删除设计'); },
                }, '删除'),
              )),
            );
          }),
        ),
      ),
    );
    libEl.appendChild(table);
  }

  renderConfigCards();
  renderTubeForm();
  renderReport();
  renderLibrary();

  // external design-changed event (config cards / header) triggers full remount via main router
  const onDesignChanged = () => { /* main router remounts on currentId change */ };
  window.addEventListener('optics:design-changed', onDesignChanged);

  return {
    refresh: () => { renderReport(); renderLibrary(); },
    destroy: () => window.removeEventListener('optics:design-changed', onDesignChanged),
  };
}

// keep BUILTIN_DESIGNS import used for potential future seeding
void BUILTIN_DESIGNS;
