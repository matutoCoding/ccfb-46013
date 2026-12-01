// Tiny DOM / canvas helpers — no framework.

export type Child = Node | string | number | false | null | undefined;

/** Hyperscript: h('div.card', { onclick }, children...) */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') el.className = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v as CSSStyleDeclaration);
      else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v as Record<string, string>);
      else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'html') el.innerHTML = String(v);
      else if (k === 'value') (el as HTMLInputElement).value = String(v);
      else if (k === 'checked') (el as HTMLInputElement).checked = Boolean(v);
      else if (k === 'disabled') (el as HTMLButtonElement).disabled = Boolean(v);
      else if (k === 'type' || k === 'min' || k === 'max' || k === 'step' || k === 'placeholder' ||
               k === 'title' || k === 'accept' || k === 'for' || k === 'id' || k === 'name' || k === 'rows' ||
               k === 'cols' || k === 'href' || k === 'download' || k === 'alt') {
        el.setAttribute(k, String(v));
      } else {
        el.setAttribute(k, String(v));
      }
    }
  }
  for (const c of children.flat()) {
    if (c === false || c === null || c === undefined) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

export function clear(el: HTMLElement) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** Set up a canvas for crisp DPR rendering; returns ctx and a resize-ready draw hook. */
export function setupCanvas(canvas: HTMLCanvasElement, cssHeight?: number): {
  ctx: CanvasRenderingContext2D;
  w: number; h: number;
  resize: () => void;
} {
  const ctx = canvas.getContext('2d')!;
  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(50, rect.width);
    const h = cssHeight ?? Math.max(120, rect.height || 220);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  };
  const { w, h } = resize();
  const ro = new ResizeObserver(() => resize());
  ro.observe(canvas);
  // expose disconnect via canvas property for page cleanup
  (canvas as unknown as { _ro?: ResizeObserver })._ro = ro;
  return { ctx, w, h, resize };
}

export function teardownCanvas(canvas: HTMLCanvasElement) {
  (canvas as unknown as { _ro?: ResizeObserver })._ro?.disconnect();
}

/** A labelled range slider with live value. */
export function slider(opts: {
  label: string;
  min: number; max: number; step: number; value: number;
  unit?: string;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}): HTMLElement {
  const val = h('span', { class: 'val' }, opts.format ? opts.format(opts.value) : `${opts.value}${opts.unit ?? ''}`);
  const input = h('input', {
    type: 'range', min: opts.min, max: opts.max, step: opts.step, value: opts.value,
    onInput: (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value);
      val.textContent = opts.format ? opts.format(v) : `${v}${opts.unit ?? ''}`;
      const pct = ((v - opts.min) / (opts.max - opts.min)) * 100;
      (input as HTMLInputElement).style.setProperty('--fill', `${pct}%`);
      opts.onChange(v);
    },
  }) as HTMLInputElement;
  input.style.setProperty('--fill', `${((opts.value - opts.min) / (opts.max - opts.min)) * 100}%`);
  return h('div', { class: 'field' },
    h('label', null, opts.label, val),
    input,
  );
}

export function numberInput(opts: {
  label?: string; value: number; min?: number; max?: number; step?: number;
  onChange: (v: number) => void;
}): HTMLElement {
  const input = h('input', {
    type: 'number', value: opts.value, min: opts.min, max: opts.max, step: opts.step ?? 'any',
    onInput: (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) opts.onChange(v);
    },
  }) as HTMLInputElement;
  if (!opts.label) return input;
  return h('div', { class: 'field' }, h('label', null, opts.label), input);
}

export function selectInput<T extends string>(opts: {
  label?: string; value: T; options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}): HTMLElement {
  const sel = h('select', null, ...opts.options.map((o) => h('option', { value: o.value, selected: o.value === opts.value }, o.label))) as HTMLSelectElement;
  sel.addEventListener('change', () => opts.onChange(sel.value as T));
  if (!opts.label) return sel;
  return h('div', { class: 'field' }, h('label', null, opts.label), sel);
}

export function toast(message: string, ms = 2600): void {
  const t = h('div', { class: 'toast' }, message);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

export function modal(title: string, content: HTMLElement, onClose?: () => void): () => void {
  const backdrop = h('div', { class: 'modal-backdrop' });
  const close = h('button', { class: 'btn sm ghost close-x', onClick: () => closeModal() }, '✕ 关闭');
  const box = h('div', { class: 'modal', role: 'dialog' }, h('h2', null, title), close, content);
  backdrop.appendChild(box);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  document.body.appendChild(backdrop);
  function closeModal() { backdrop.remove(); onClose?.(); }
  return closeModal;
}

export function fmt(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 100000 || (Math.abs(v) < 0.001 && v !== 0)) return v.toExponential(2);
  return v.toFixed(digits);
}
