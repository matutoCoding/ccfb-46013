// Page 2: 镜片参数 — full parameter table for every surface:
// radius R (+ plane flag), conic K, aperture, obscuration, position/spacing,
// glass material (resolved at the design wavelength) and asphere coefficients.

import { h, clear, toast } from '../dom';
import { store } from '../store';
import { GLASSES, GLASS_MAP, glassName } from '../../core/materials';
import { paraxialReport } from '../../core/paraxial';
import { BUILTIN_DESIGNS, cloneSystem } from '../../core/designs';
import type { Surface } from '../../core/types';

const ROLE_LABEL: Record<string, string> = {
  primary: '主镜', secondary: '副镜', diagonal: '平面副镜',
  correctorFront: '改正板前', correctorBack: '改正板后', image: '焦平面', window: '窗口', generic: '元件',
};

export function mount(root: HTMLElement): { refresh?: () => void; destroy?: () => void } {
  const head = h('div', { class: 'page-head' },
    h('h1', null, '镜片参数'),
    h('p', null, '录入/修改每个光学面的曲率半径 R（局部坐标系，球心在轴正向为正）、圆锥系数 K（0 球面 / -1 抛物面 / <-1 双曲面）、口径、中央遮挡、轴向位置与玻璃材料。修改后光路图与点列图在下一次打开/追迹时使用新参数。'),
  );
  root.appendChild(head);

  const topBar = h('div', { class: 'row', style: { marginBottom: '12px' } },
    h('div', { class: 'badge', id: 'efl-badge' }, '近轴 EFL：计算中…'),
    h('div', { class: 'badge', id: 'err-badge' }, '解析误差：—'),
    h('div', { class: 'header-spacer' }),
    h('button', {
      class: 'btn', onClick: () => {
        const b = BUILTIN_DESIGNS.find((d) => d.config === store.current.config);
        if (b) { store.selectDesign(b.id); window.dispatchEvent(new CustomEvent('optics:design-changed')); toast('已恢复为内置测试参数'); }
      },
    }, '↺ 恢复本结构内置参数'),
  );
  root.appendChild(topBar);

  const card = h('div', { class: 'card' });
  root.appendChild(card);
  const tableWrap = h('div', { class: 'table-wrap' });
  card.appendChild(tableWrap);

  const asphereCard = h('div', { class: 'card', style: { marginTop: '14px' } });
  asphereCard.appendChild(h('h2', null, '非球面系数（Sag 附加项）', h('span', { class: 'tag' }, 'a4·r⁴ + a6·r⁶ + …')));
  const aspBody = h('div');
  asphereCard.appendChild(aspBody);
  root.appendChild(asphereCard);

  function numCell(s: Surface, key: 'R' | 'K' | 'diameter' | 'obscuration', step = 'any', width = 92): HTMLElement {
    const isR = key === 'R';
    const val = isR && !isFinite(s.R) ? 0 : s[key] as number;
    const input = h('input', {
      type: 'number', step, value: val, style: { width: `${width}px` },
      title: isR ? '曲率半径 mm；平面请勾选右侧「平面」' : '',
      onInput: (e: Event) => {
        const v = Number((e.target as HTMLInputElement).value);
        if (!Number.isFinite(v)) return;
        store.mutate((sys) => {
          const t = sys.surfaces.find((x) => x.id === s.id)!;
          if (isR) t.R = v; else (t[key] as number) = v;
        });
        updateReadouts();
      },
    }) as HTMLInputElement;
    if (isR && !isFinite(s.R)) input.disabled = true;
    return input;
  }

  function planeCell(s: Surface): HTMLElement {
    const cb = h('input', {
      type: 'checkbox', checked: !isFinite(s.R),
      onChange: (e: Event) => {
        const on = (e.target as HTMLInputElement).checked;
        store.mutate((sys) => {
          const t = sys.surfaces.find((x) => x.id === s.id)!;
          t.R = on ? Infinity : 1000;
        });
        mountTable(); updateReadouts();
      },
    }) as HTMLInputElement;
    return h('label', { class: 'check', title: 'R=∞ 平面（或仅含非球面项的基底）' }, cb, '平面');
  }

  function posCell(s: Surface, axis: 'z' | 'x'): HTMLElement {
    const input = h('input', {
      type: 'number', step: 'any', value: s.center[axis === 'z' ? 2 : 0], style: { width: '84px' },
      onInput: (e: Event) => {
        const v = Number((e.target as HTMLInputElement).value);
        if (!Number.isFinite(v)) return;
        store.mutate((sys) => {
          const t = sys.surfaces.find((x) => x.id === s.id)!;
          t.center[axis === 'z' ? 2 : 0] = v;
        });
        updateReadouts();
      },
    }) as HTMLInputElement;
    return input;
  }

  function materialCell(s: Surface): HTMLElement {
    if (s.kind !== 'refractor') return h('span', { class: 'faint' }, '反射面');
    const isFront = s.role === 'correctorFront';
    const currentId = (isFront ? s.glassAfterId : s.glassBeforeId) ?? 'bk7';
    const sel = h('select', { style: { width: '130px' } },
      ...GLASSES.map((g) => h('option', { value: g.id, selected: g.id === currentId }, g.name)));
    sel.addEventListener('change', () => {
      const id = sel.value;
      store.mutate((sys) => {
        const t = sys.surfaces.find((x) => x.id === s.id)!;
        if (isFront) { t.glassAfterId = id; t.nAfter = undefined; }
        else { t.glassBeforeId = id; t.nBefore = undefined; }
      });
      updateReadouts();
    });
    const n = GLASS_MAP.get(currentId)?.cauchy ? resolveN(currentId, store.wavelengthNm) : 1;
    return h('div', null, sel, h('div', { class: 'faint mono', style: { fontSize: '10.5px' } }, `n@${store.wavelengthNm}nm=${n.toFixed(4)}`));
  }

  function resolveN(id: string, wl: number): number {
    const g = GLASS_MAP.get(id);
    if (!g || id === 'air') return 1;
    const um = wl / 1000;
    const [A, B, C] = g.cauchy;
    return A + B / (um * um) + C / (um ** 4);
  }

  function aspCell(s: Surface): HTMLElement {
    const coeffs = s.asphere ?? [];
    const txt = coeffs.length ? coeffs.map((c) => c.toExponential(2)).join(', ') : '—';
    return h('span', { class: 'mono', style: { fontSize: '11px', color: '#b9a7ff' } }, txt);
  }

  function mountTable() {
    clear(tableWrap);
    const sys = store.current;
    const rows = sys.surfaces.map((s, idx) => {
      const spacing = idx > 0 ? s.center[2] - sys.surfaces[idx - 1]!.center[2] : null;
      return h('tr', { 'data-sid': s.id },
        h('td', null, h('strong', null, s.name), h('div', { class: 'faint', style: { fontSize: '10.5px' } }, s.id)),
        h('td', null, h('span', { class: `role-pill role-${s.role}` }, ROLE_LABEL[s.role] ?? s.role)),
        h('td', { class: 'num' }, numCell(s, 'R')),
        h('td', null, planeCell(s)),
        h('td', { class: 'num' }, numCell(s, 'K', 'any', 76)),
        h('td', { class: 'num' }, numCell(s, 'diameter', 'any', 70)),
        h('td', { class: 'num' }, numCell(s, 'obscuration', 'any', 70)),
        h('td', { class: 'num' }, posCell(s, 'z')),
        h('td', { class: 'num' }, posCell(s, 'x')),
        h('td', null, materialCell(s)),
        h('td', null, aspCell(s)),
        h('td', { class: 'num mono spacing-cell' }, spacing !== null ? `${spacing.toFixed(1)}` : '—'),
      );
    });
    const table = h('table', { class: 'data' },
      h('thead', null, h('tr', null,
        h('th', null, '元件'), h('th', null, '角色'),
        h('th', null, 'R (mm)'), h('th', null, '平面'), h('th', null, 'K'),
        h('th', null, '口径Φ'), h('th', null, '遮挡Φ'),
        h('th', null, '位置 z'), h('th', null, '位置 x'),
        h('th', null, '玻璃 / n'), h('th', null, '非球面系数'),
        h('th', null, 'Δz 间距'))),
      h('tbody', null, ...rows),
    );
    tableWrap.appendChild(table);
  }

  function mountAsphereEditor() {
    clear(aspBody);
    const sys = store.current;
    const aspSurfaces = sys.surfaces.filter((s) => s.role === 'correctorFront' || (s.asphere && s.asphere.length));
    if (aspSurfaces.length === 0) {
      aspBody.appendChild(h('p', { class: 'muted' }, '当前设计没有非球面项。施密特改正板使用 a4 项校正球差。'));
      return;
    }
    const grid = h('div', { class: 'grid cols-2' });
    for (const s of aspSurfaces) {
      const coeffs = s.asphere ?? [0];
      const card = h('div', { class: 'card', style: { background: 'var(--panel-2)' } });
      card.appendChild(h('h2', { style: { fontSize: '13px' } }, s.name));
      const edits: HTMLElement[] = [];
      const powers = [4, 6, 8, 10];
      for (let i = 0; i < 4; i++) {
        const row = h('div', { class: 'row', style: { marginBottom: '6px' } },
          h('label', { class: 'mono', style: { width: '52px', color: 'var(--violet)', fontSize: '12px' } }, `a${powers[i]}`),
          (() => {
            const inp = h('input', {
              type: 'number', step: 'any', value: coeffs[i] ?? 0, style: { fontFamily: 'var(--mono)' },
              onInput: (e: Event) => {
                const v = Number((e.target as HTMLInputElement).value);
                if (!Number.isFinite(v)) return;
                store.mutate((sys2) => {
                  const t = sys2.surfaces.find((x) => x.id === s.id)!;
                  const arr = t.asphere ? t.asphere.slice() : [0, 0, 0, 0];
                  while (arr.length <= i) arr.push(0);
                  arr[i] = v;
                  t.asphere = arr.filter((c, j) => j <= i || c !== 0);
                });
                updateReadouts();
              },
            }) as HTMLInputElement;
            return inp;
          })(),
          h('span', { class: 'faint mono', style: { fontSize: '10.5px' } }, `mm^-${powers[i] - 1}`),
        );
        edits.push(row);
        card.appendChild(row);
      }
      card.appendChild(h('div', { class: 'card-actions' },
        h('button', {
          class: 'btn sm ghost', onClick: () => {
            store.mutate((sys2) => { const t = sys2.surfaces.find((x) => x.id === s.id)!; t.asphere = undefined; });
            mountTable(); mountAsphereEditor(); updateReadouts();
          },
        }, '清除非球面')));
      grid.appendChild(card);
    }
    aspBody.appendChild(grid);
  }

  function updateReadouts() {
    const r = paraxialReport(store.current);
    const badge = document.getElementById('efl-badge');
    if (badge) {
      badge.textContent = `近轴 EFL：${r.efl.toFixed(2)} mm（解析 ${r.analytic.toFixed(2)}）`;
      badge.className = `badge ${r.relError < 1e-4 ? 'gpu' : 'cpu'}`;
    }
    const eb = document.getElementById('err-badge');
    if (eb) {
      eb.textContent = `近轴/解析误差：${(r.relError * 100).toExponential(2)}%（阈值 0.01%）`;
      eb.className = `badge ${r.relError < 1e-4 ? 'gpu' : 'cpu'}`;
    }
    // refresh spacing cells
    const rows = tableWrap.querySelectorAll('tr[data-sid]');
    rows.forEach((tr, idx) => {
      const cell = tr.querySelector('.spacing-cell');
      const sys = store.current;
      if (cell && idx > 0) {
        const sp = sys.surfaces[idx]!.center[2] - sys.surfaces[idx - 1]!.center[2];
        cell.textContent = sp.toFixed(1);
      }
    });
  }

  mountTable();
  mountAsphereEditor();
  updateReadouts();

  // wavelength change from header updates n labels; cheap refresh of material n via remount of table only if needed
  const unsub = store.subscribe(() => {
    // Only react to wavelength changes (version bumps from our own edits also arrive;
    // updateReadouts is idempotent and does not rebuild inputs).
    updateReadouts();
  });

  return {
    refresh: () => { mountTable(); mountAsphereEditor(); updateReadouts(); },
    destroy: () => unsub(),
  };
}

// re-export for potential reuse
export { cloneSystem, glassName };
