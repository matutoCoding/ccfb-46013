// IndexedDB persistence for optical designs. Built-in designs live in code;
// user-saved designs and the autosaved working copy live in IndexedDB.
// Also provides Infinity-safe JSON export/import (JSON would flatten
// R = Infinity plane radii to null).

import type { OpticalSystem } from './types';

const DB_NAME = 'telescope-optics-lab';
const DB_VERSION = 1;
const STORE = 'designs';
const AUTOSAVE_ID = '__autosave__';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const store = t.objectStore(STORE);
        const req = run(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export async function listStoredDesigns(): Promise<OpticalSystem[]> {
  try {
    const all = await tx<OpticalSystem[]>('readonly', (store) => store.getAll() as IDBRequest<OpticalSystem[]>);
    return (all ?? []).filter((d) => d.id !== AUTOSAVE_ID).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  } catch {
    return [];
  }
}

export async function saveDesign(sys: OpticalSystem): Promise<void> {
  const record: OpticalSystem = { ...sys, updatedAt: Date.now() };
  await tx('readwrite', (store) => store.put(record));
}

export async function deleteStoredDesign(id: string): Promise<void> {
  await tx('readwrite', (store) => store.delete(id));
}

export async function saveAutosave(sys: OpticalSystem): Promise<void> {
  try {
    await tx('readwrite', (store) =>
      store.put({ id: AUTOSAVE_ID, payload: sys, updatedAt: Date.now() }),
    );
  } catch {
    /* storage unavailable (private mode etc.) — app still works in memory */
  }
}

export async function loadAutosave(): Promise<OpticalSystem | null> {
  try {
    const rec = await tx<{ id: string; payload?: OpticalSystem } | undefined>(
      'readonly',
      (store) => store.get(AUTOSAVE_ID) as IDBRequest<{ id: string; payload?: OpticalSystem } | undefined>,
    );
    return rec?.payload ?? null;
  } catch {
    return null;
  }
}

// ---- Infinity-safe JSON export / import ----
const INF = '__INF__';

export function exportDesignJson(sys: OpticalSystem): string {
  return JSON.stringify(
    sys,
    (_k, v) => {
      if (typeof v === 'number' && !isFinite(v)) return INF;
      return v;
    },
    2,
  );
}

export function importDesignJson(text: string): OpticalSystem {
  const parsed = JSON.parse(text, (_k, v) => {
    if (v === INF) return Infinity;
    return v;
  });
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.surfaces)) {
    throw new Error('不是有效的设计文件（缺少 surfaces）');
  }
  const sys = parsed as OpticalSystem;
  sys.builtin = false;
  sys.id = sys.id && !sys.id.startsWith('builtin-') ? sys.id : `user-${Date.now().toString(36)}`;
  return sys;
}

/** Download a design as a .json file (browser only). */
export function downloadDesign(sys: OpticalSystem) {
  const blob = new Blob([exportDesignJson(sys)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${sys.name.replace(/[\\/:*?"<>|\s]+/g, '_')}.optics.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
