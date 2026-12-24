/**
 * Paths in the agent's words that name a file made in this session. Only those become links, shown
 * as the file name alone; every other path stays exactly as the agent wrote it. Pure.
 */
import type { MadeFile } from './core';

/** A made file that can be opened here, by its name in lower case. The newest wins. */
export function openableByName(files: readonly MadeFile[]): Map<string, MadeFile> {
  const out = new Map<string, MadeFile>();
  for (const f of files) {
    if (f.type === null) continue;
    const key = f.name.toLowerCase();
    const have = out.get(key);
    if (!have || have.at <= f.at) out.set(key, f);
  }
  return out;
}

const unquote = (s: string): string => s.trim().replace(/^["']|["']$/g, '');

/** The made file a whole code span (or link target) names, if it is that file's name or one path ending in it. */
export function fileNamedBy(span: string, byName: ReadonlyMap<string, MadeFile>): MadeFile | undefined {
  const s = unquote(span);
  if (!s) return undefined;
  const whole = byName.get(s.toLowerCase());
  if (whole) return whole;
  const last = s.split(/[\\/]/).pop()!;
  if (last === s) return undefined;
  // With a space in it, only something that starts like a path is one; "node make.mjs out/x.pdf" is a command.
  if (/\s/.test(s) && !/^([A-Za-z]:[\\/]|~[\\/]|\.{0,2}[\\/]|file:)/.test(s)) return undefined;
  return byName.get(last.toLowerCase());
}

export type TextPart = { text: string; file?: undefined } | { text: string; file: MadeFile };

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Splits prose at bare paths that end in the name of a made file. */
export function splitBarePaths(text: string, byName: ReadonlyMap<string, MadeFile>): TextPart[] {
  if (!byName.size || !/[\\/]/.test(text)) return [{ text }];
  const names = [...byName.values()].map((f) => escape(f.name)).sort((a, b) => b.length - a.length);
  // From a drive or ~ a folder may hold spaces; any other path is one unbroken run of characters.
  // A folder name may hold spaces but not "something.ext " (that is one path ending and prose going on).
  const rooted = String.raw`(?:[A-Za-z]:|~)[\\/](?:(?!\s)(?:(?!\.\w{1,5}\s)[^\\/\n\x60"'<>|*?:])+[\\/])*?`;
  const loose = String.raw`[^\s\x60"'<>|*?()\[\]]*[\\/]`;
  const re = new RegExp(`(?:${rooted}|${loose})(?:${names.join('|')})(?![\\w\\\\/-]|\\.\\w)`, 'gi');
  const out: TextPart[] = [];
  let from = 0;
  for (const m of text.matchAll(re)) {
    // A web address ending in the same name is not this file.
    const before = text.slice(0, m.index);
    if (/https?:$/i.test(before) || /https?:\/\/\S*$/i.test(before + m[0])) continue;
    const file = byName.get(m[0].split(/[\\/]/).pop()!.toLowerCase());
    if (!file) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    out.push({ text: m[0], file });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out.length ? out : [{ text }];
}
