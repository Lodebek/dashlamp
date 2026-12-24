/**
 * Files a session made, as the conversation shows them: which turn each belongs under, which can be
 * opened, and the words on a tile. Pure: no storage, no network.
 */
import type { MadeFile } from './core';
import type { MergedTurn } from './conversation-merge';

/** The list of one session's made files, opened on this device. */
export interface SessionFiles {
  session_id: string;
  files: MadeFile[];
  /** Files made that the list has no room for. */
  more: number;
}

export interface PlacedFiles {
  /** Turn index to the files shown under that turn. */
  byTurn: Map<number, MadeFile[]>;
  /** Made after the last loaded answer: shown at the end of the conversation. */
  atEnd: MadeFile[];
}

/**
 * A file is noted when the agent finishes, so it goes under the last answer written before that.
 * When a later message of yours also came before it, that turn's answer has not arrived yet, so the
 * file waits at the end. Files older than everything loaded wait for "Show earlier".
 */
export function placeFiles(turns: readonly MergedTurn[], files: readonly MadeFile[], hasEarlier: boolean): PlacedFiles {
  const byTurn = new Map<number, MadeFile[]>();
  const atEnd: MadeFile[] = [];
  for (const file of files) {
    let last: MergedTurn | null = null;
    for (const t of turns) {
      if (t.turn.at !== null && t.turn.at <= file.at) last = t;
    }
    if (!last) {
      if (!hasEarlier) atEnd.push(file);
      continue;
    }
    if (last.turn.who !== 'agent') {
      atEnd.push(file);
      continue;
    }
    const list = byTurn.get(last.index);
    if (list) list.push(file);
    else byTurn.set(last.index, [file]);
  }
  return { byTurn, atEnd };
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "Picture · 24 KB", "PDF · 2 pages · 1.2 MB", or the size alone for a file that is only listed. */
export function fileDetail(file: MadeFile): string {
  const kind = file.type === null ? null : file.type === 'pdf' ? 'PDF' : 'Picture';
  const pages = file.pages ? `${file.pages} ${file.pages === 1 ? 'page' : 'pages'}` : null;
  return [kind, pages, formatSize(file.size)].filter(Boolean).join(' · ');
}
