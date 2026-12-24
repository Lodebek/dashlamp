'use client';

/**
 * Files opened or previewed in this tab. The bytes live in memory only: nothing is written to
 * storage, and they are let go when the session page closes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getFileChunk, getFileStatus, openFileChunk, requestFile } from '@/data/api';
import type { PcConnection } from '@/data/types';
import { MADE_MIME, type MadeFile, type MadeType } from '@/lib/core';
import { fetchMadeFile, type FileWait } from '@/lib/file-fetch';

export interface OpenedFile {
  type: MadeType;
  bytes: Uint8Array<ArrayBuffer>;
  /** An address of the bytes in this page's memory, for pictures. */
  url: string;
}

export interface MadeCache {
  get(file: MadeFile): OpenedFile | undefined;
  open(file: MadeFile, signal: AbortSignal, onWait: (w: FileWait) => void): Promise<OpenedFile>;
  /**
   * A card that came on screen asks to load its preview by itself. Answered a moment later, newest
   * file first. Yes only for the newest AUTO_PREVIEWS files that have a preview (an older one never
   * takes a newer one's place), and for at most that many in a visit to the page. Returns a cancel.
   */
  want(file: MadeFile, answer: (go: boolean) => void): () => void;
}

export const AUTO_PREVIEWS = 3;
export const AUTO_PREVIEW_MAX_BYTES = 3 * 1024 * 1024;
/** Cards that come on screen together are decided together, so the newest goes first. */
const SETTLE_MS = 150;

/** A file made again later is a different copy. */
const keyOf = (file: MadeFile): string => `${file.id}:${file.at}:${file.size}`;

/** One fetch of one file, shared by its preview and the viewer. */
interface Running {
  ctl: AbortController;
  users: Set<(w: FileWait) => void>;
  last: FileWait | null;
  done: Promise<OpenedFile>;
}

/** Where a file's bytes come from instead of the computer (the public demo's pretend account). */
export type LoadFile = (file: MadeFile) => Promise<{ type: MadeType; bytes: Uint8Array<ArrayBuffer> }>;

export function useMadeCache(sessionId: string | undefined, pcName: string, pcConnection: PcConnection | undefined, made?: readonly MadeFile[], load?: LoadFile): MadeCache {
  const loader = useRef(load);
  loader.current = load;
  const files = useRef(made);
  files.current = made;
  const held = useRef(new Map<string, OpenedFile>());
  const running = useRef(new Map<string, Running>());
  const connection = useRef(pcConnection);
  connection.current = pcConnection;
  const claimed = useRef(new Set<string>());
  const asking = useRef<{ file: MadeFile; answer: (go: boolean) => void }[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [count, setCount] = useState(0);

  useEffect(() => {
    const files = held.current;
    const fetches = running.current;
    const budget = claimed.current;
    return () => {
      for (const r of fetches.values()) r.ctl.abort();
      fetches.clear();
      for (const f of files.values()) URL.revokeObjectURL(f.url);
      files.clear();
      budget.clear();
    };
  }, [sessionId]);

  const get = useCallback((file: MadeFile) => held.current.get(keyOf(file)), []);

  const open = useCallback(
    (file: MadeFile, signal: AbortSignal, onWait: (w: FileWait) => void): Promise<OpenedFile> => {
      const key = keyOf(file);
      const have = held.current.get(key);
      if (have) return Promise.resolve(have);
      let r = running.current.get(key);
      if (!r) {
        const ctl = new AbortController();
        const users = new Set<(w: FileWait) => void>();
        const mine = { ctl, users, last: null } as unknown as Running;
        running.current.set(key, mine);
        const fetched = loader.current ? loader.current(file) : fetchMadeFile(
          {
            ask: requestFile,
            status: getFileStatus,
            chunk: getFileChunk,
            open: openFileChunk,
            pcAway: () => connection.current === 'unreachable' || connection.current === 'never_synced',
            sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
            now: () => Date.now(),
          },
          {
            sessionId: sessionId ?? '',
            file,
            pcName,
            signal: ctl.signal,
            onWait: (w) => {
              mine.last = w;
              for (const tell of [...users]) tell(w);
            },
          },
        );
        mine.done = fetched
          .then((got) => {
            const opened: OpenedFile = { ...got, url: URL.createObjectURL(new Blob([got.bytes], { type: MADE_MIME[got.type] })) };
            held.current.set(key, opened);
            setCount((n) => n + 1);
            return opened;
          })
          .finally(() => {
            if (running.current.get(key) === mine) running.current.delete(key);
          });
        // Whoever is still waiting hears of a failure; nobody waiting is not an error.
        mine.done.catch(() => {});
        r = mine;
      }
      const fetching = r;
      const user = (w: FileWait) => onWait(w);
      fetching.users.add(user);
      const leave = () => {
        fetching.users.delete(user);
        if (fetching.users.size) return;
        fetching.ctl.abort();
        if (running.current.get(key) === fetching) running.current.delete(key);
      };
      signal.addEventListener('abort', leave, { once: true });
      if (fetching.last) user(fetching.last);
      return fetching.done.finally(() => {
        signal.removeEventListener('abort', leave);
        fetching.users.delete(user);
      });
    },
    [sessionId, pcName],
  );

  const want = useCallback((file: MadeFile, answer: (go: boolean) => void) => {
    const entry = { file, answer };
    asking.current.push(entry);
    timer.current ??= setTimeout(() => {
      timer.current = null;
      const now = asking.current.splice(0).sort((a, b) => b.file.at - a.file.at);
      const newest = new Set(
        (files.current ?? [])
          .filter((f) => f.type !== null && f.size <= AUTO_PREVIEW_MAX_BYTES)
          .sort((a, b) => b.at - a.at)
          .slice(0, AUTO_PREVIEWS)
          .map(keyOf),
      );
      for (const a of now) {
        const key = keyOf(a.file);
        const go = claimed.current.has(key) || (claimed.current.size < AUTO_PREVIEWS && newest.has(key));
        if (go) claimed.current.add(key);
        a.answer(go);
      }
    }, SETTLE_MS);
    return () => {
      asking.current = asking.current.filter((a) => a !== entry);
    };
  }, []);

  // A new object when something arrives, so whatever shows files draws again.
  return useMemo(() => ({ get, open, want, count }), [get, open, want, count]);
}
