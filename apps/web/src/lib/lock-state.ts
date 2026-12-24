/**
 * Whether this device's fingerprint or face lock is on, and whether it is open in this tab.
 *
 * No imports, so the lowest layer (data/http.ts) can ask it before every request. The record says
 * only which passkey to ask for; the proof of an unlock is kept in memory and nowhere else, so
 * every page load starts locked.
 */

export interface StoredLock {
  device_id: string;
  credential_id: string;
  rp_id: string;
  idle_seconds: number;
  /** The statement this device signed when the lock was turned on; a computer is sent it with each message. */
  statement: unknown;
}

/** 'signed_out': the lock cannot be opened because nobody is signed in; the sign-in screen shows instead. */
export type LockStatus = 'off' | 'locked' | 'unlocked' | 'signed_out';

export interface LockSnapshot {
  status: LockStatus;
  record: StoredLock | null;
}

/** A lock closes this long after it was opened, however much it is used. */
export const LOCK_MAX_MS = 12 * 60 * 60 * 1000;

const KEY = 'dashlamp-lock-v1';
const USED = 'dashlamp-lock-used';
const SERVER: LockSnapshot = { status: 'off', record: null };

let snapshot: LockSnapshot | null = null;
let proof: unknown = null;
let unlockedAt = 0;
let usedHere = 0;
const listeners = new Set<() => void>();

function read(): StoredLock | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Partial<StoredLock> | null;
    return v && typeof v.device_id === 'string' && typeof v.credential_id === 'string' && typeof v.rp_id === 'string' && typeof v.idle_seconds === 'number'
      ? (v as StoredLock)
      : null;
  } catch {
    return null;
  }
}

function write(record: StoredLock | null): void {
  try {
    if (record) window.localStorage.setItem(KEY, JSON.stringify(record));
    else window.localStorage.removeItem(KEY);
  } catch {
    // No storage: the server still says when this browser is locked.
  }
}

export function lockSnapshot(): LockSnapshot {
  if (typeof window === 'undefined') return SERVER;
  if (!snapshot) {
    const record = read();
    snapshot = { status: record ? 'locked' : 'off', record };
  }
  return snapshot;
}

export const serverLockSnapshot = (): LockSnapshot => SERVER;

function set(next: LockSnapshot): void {
  snapshot = next;
  listeners.forEach((l) => l());
}

export function subscribeLock(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab turned the lock on or off.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    const record = read();
    const now = lockSnapshot();
    if (!record) set({ status: 'off', record: null });
    else set({ status: now.status === 'unlocked' ? 'unlocked' : 'locked', record });
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function setLocked(): void {
  proof = null;
  const { status, record } = lockSnapshot();
  if (status !== 'locked') set({ status: 'locked', record });
}

export function setSignedOut(): void {
  proof = null;
  const { status, record } = lockSnapshot();
  if (status === 'locked') set({ status: 'signed_out', record });
}

export function setUnlocked(record: StoredLock, unlockProof: unknown): void {
  proof = unlockProof;
  unlockedAt = Date.now();
  noteUse(unlockedAt);
  write(record);
  set({ status: 'unlocked', record });
}

export function setOff(): void {
  proof = null;
  write(null);
  set({ status: 'off', record: null });
}

export function updateRecord(record: StoredLock): void {
  write(record);
  set({ status: lockSnapshot().status, record });
}

/** The proof of this tab's last unlock, or null. */
export const unlockProofHere = (): unknown => proof;

/** The person used the app. Shared between tabs, so one tab in use keeps the others open. */
export function noteUse(now: number): void {
  usedHere = now;
  try {
    window.localStorage.setItem(USED, String(now));
  } catch {
    // This tab's own note will do.
  }
}

/** True once an open lock has gone its idle time without use, or 12 hours since it was opened. */
export function lockExpired(now: number): boolean {
  const { status, record } = lockSnapshot();
  if (status !== 'unlocked' || !record) return false;
  let used = usedHere;
  try {
    used = Math.max(used, Number(window.localStorage.getItem(USED) ?? 0) || 0);
  } catch {
    // No storage: this tab's own note.
  }
  return now - unlockedAt >= LOCK_MAX_MS || now - used >= record.idle_seconds * 1000;
}

/** What this device calls its unlock, in the person's words. */
export function unlockWords(): string {
  return typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent) ? 'Windows Hello' : 'fingerprint or face';
}
