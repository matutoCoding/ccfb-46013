// Global app state: design library (built-ins + IndexedDB user designs),
// the working copy, current page and a lightweight change subscription.

import { BUILTIN_DESIGNS, cloneSystem } from '../core/designs';
import type { OpticalSystem } from '../core/types';
import { listStoredDesigns, loadAutosave, saveAutosave, saveDesign, deleteStoredDesign } from '../core/storage';

export type PageId = 'tube' | 'elements' | 'layout' | 'spot' | 'star' | 'foucault' | 'tolerance';

type Listener = () => void;

class AppStore {
  designs: OpticalSystem[] = BUILTIN_DESIGNS.map((d) => cloneSystem(d));
  current: OpticalSystem = cloneSystem(BUILTIN_DESIGNS[0]!);
  currentId: string = BUILTIN_DESIGNS[0]!.id;
  page: PageId = 'tube';
  wavelengthNm = 550;
  dirty = false;
  ready = false;
  backend: 'webgpu' | 'cpu' = 'cpu';
  /** Bumped on every mutation / design switch so pages can react. */
  version = 0;

  private listeners = new Set<Listener>();
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) fn();
  }

  async init(): Promise<void> {
    try {
      const stored = await listStoredDesigns();
      this.designs = [...BUILTIN_DESIGNS.map((d) => cloneSystem(d)), ...stored];
      const auto = await loadAutosave();
      if (auto && (auto as OpticalSystem).surfaces?.length) {
        const sys = auto as OpticalSystem;
        this.current = sys;
        this.currentId = sys.id;
        this.dirty = true;
      }
    } catch (err) {
      console.warn('store init failed', err);
    }
    this.ready = true;
    this.bump();
  }

  findDesign(id: string): OpticalSystem | undefined {
    return this.designs.find((d) => d.id === id);
  }

  setPage(p: PageId) {
    this.page = p;
    this.emit();
  }

  selectDesign(id: string) {
    const d = this.findDesign(id);
    if (!d) return;
    this.current = cloneSystem(d);
    this.currentId = id;
    this.dirty = false;
    this.bump();
    this.scheduleAutosave();
  }

  /** Mutate the working design in place; pages refresh via subscription. */
  mutate(fn: (sys: OpticalSystem) => void) {
    fn(this.current);
    this.dirty = true;
    this.bump();
    this.scheduleAutosave();
  }

  setWavelength(nm: number) {
    this.wavelengthNm = nm;
    this.current.wavelengthNm = nm;
    this.bump();
    this.scheduleAutosave();
  }

  bump() {
    this.version++;
    this.emit();
  }

  private scheduleAutosave() {
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => {
      // Persist the working copy under the autosave key (storage wraps payload).
      saveAutosave(this.current).catch(() => {});
    }, 600);
  }

  /** Save current working design into IndexedDB. Built-ins are saved as a user copy. */
  async saveCurrent(): Promise<OpticalSystem> {
    let toSave = this.current;
    if (this.current.builtin) {
      toSave = cloneSystem(this.current);
      toSave.builtin = false;
      toSave.id = `user-${Date.now().toString(36)}`;
      toSave.name = `${this.current.name.replace(/（.*?）/, '')} · 我的设计`;
      this.designs.push(toSave);
      this.current = cloneSystem(toSave);
      this.currentId = toSave.id;
    }
    await saveDesign(toSave);
    this.dirty = false;
    this.bump();
    return toSave;
  }

  async removeStored(id: string) {
    await deleteStoredDesign(id);
    this.designs = this.designs.filter((d) => d.id !== id || d.builtin);
    if (this.currentId === id) this.selectDesign(BUILTIN_DESIGNS[0]!.id);
    else this.bump();
  }

  addImported(sys: OpticalSystem) {
    this.designs.push(sys);
    this.current = cloneSystem(sys);
    this.currentId = sys.id;
    this.dirty = false;
    this.bump();
    this.scheduleAutosave();
  }
}

export const store = new AppStore();
