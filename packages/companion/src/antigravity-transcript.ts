/**
 * Antigravity's conversation file: <app data>/brain/<conversationId>/.system_generated/logs/
 * transcript.jsonl, one JSON object per line. Its hooks page names the file but not the format;
 * the shape read here (step_index, source, type, status, created_at, content) is what was observed
 * on a real install. Anything else is skipped, never thrown on.
 *
 * Read on this PC only. The same rules as for Claude Code apply afterwards: a conversation page is
 * scrubbed and sealed (conversation.ts), and only the end of what the agent said when it stopped is
 * uploaded with the stop, scrubbed and capped like any other.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import * as C from './core.js';
import { isPlainObject } from './fsutil.js';
import { typedPart, userInput } from './normalize.js';

/** The most read from the end of a file to find what was said last, and from its start for the first words. */
const TAIL_BYTES = 1024 * 1024;
const HEAD_BYTES = 1024 * 1024;
const DID_MAX = 12;

/** What each kind of tool step is called in "Did N things". */
const STEPS: Record<string, string> = {
  RUN_COMMAND: 'Ran a command',
  VIEW_FILE: 'Read a file',
  CODE_ACTION: 'Edited a file',
  GREP_SEARCH: 'Searched the files',
  LIST_DIRECTORY: 'Searched the files',
  SEARCH_WEB: 'Looked something up on the web',
  READ_URL_CONTENT: 'Looked something up on the web',
  GENERATE_IMAGE: 'Used generate image',
  GENERIC: 'Used a tool',
  ERROR_MESSAGE: 'A step failed',
};

/**
 * The path a hook delivered, if it is this conversation's own transcript inside the person's
 * .gemini folder, else null. The path comes from another program, so nothing else is ever opened:
 * links and ".." are resolved first.
 */
export function antigravityTranscript(file: unknown, conversationId: string): string | null {
  if (typeof file !== 'string' || file.length > 1024 || !path.isAbsolute(file) || !/^[A-Za-z0-9_-]{1,100}$/.test(conversationId)) return null;
  try {
    const real = fs.realpathSync(file);
    const inside = path.relative(fs.realpathSync(path.join(os.homedir(), '.gemini')), real);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
    const parts = inside.split(path.sep);
    const tail = parts.slice(-5);
    if (tail.length !== 5 || tail[0] !== 'brain' || tail[1] !== conversationId || tail[2] !== '.system_generated' || tail[3] !== 'logs') return null;
    if (!tail[4]!.endsWith('.jsonl') || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

function parse(line: string): Record<string, unknown> | null {
  if (!line.startsWith('{')) return null;
  try {
    const v: unknown = JSON.parse(line);
    return isPlainObject(v) ? v : null;
  } catch {
    return null;
  }
}

function typedOf(j: Record<string, unknown>): string {
  if (j['type'] !== 'USER_INPUT' || j['source'] === 'SYSTEM' || j['source'] === 'MODEL') return '';
  return typedPart(userInput(j['content']) ?? '');
}

function saidOf(j: Record<string, unknown>): string {
  return j['type'] === 'PLANNER_RESPONSE' && typeof j['content'] === 'string' ? j['content'].trim() : '';
}

function cut(text: string): string {
  return text.length > C.CONVERSATION_TURN_CHARS ? `${text.slice(0, C.CONVERSATION_TURN_CHARS)}\n\n[The rest of this message is not shown here.]` : text;
}

/** Turns from transcript lines, fed in order. `thinking` and tool output are never read. */
export class AntigravityReader {
  private readonly out: C.ConversationTurn[] = [];

  push(line: string): void {
    const j = parse(line);
    if (!j) return;
    const ms = typeof j['created_at'] === 'string' ? Date.parse(j['created_at']) : NaN;
    const at = Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    const typed = typedOf(j);
    if (typed) {
      this.out.push({ who: 'you', text: cut(typed), at });
      return;
    }
    const said = saidOf(j);
    const step = typeof j['type'] === 'string' ? (Object.hasOwn(STEPS, j['type']) ? STEPS[j['type']]! : null) : null;
    if (!said && !step) return;
    let last = this.out[this.out.length - 1];
    if (!last || last.who !== 'agent') {
      last = { who: 'agent', text: '', at };
      this.out.push(last);
    }
    if (said) last.text = cut(last.text ? `${last.text}\n\n${said}` : said);
    if (step) {
      const did = (last.did ??= []);
      if (did[did.length - 1] !== step) {
        if (did.length < DID_MAX) did.push(step);
        else if (did.length === DID_MAX) did.push('…and more');
      }
    }
  }

  turns(): C.ConversationTurn[] {
    return this.out;
  }
}

/** Whole lines of one end of a file, at most `bytes` of it. */
async function linesOf(file: string, from: 'start' | 'end', bytes: number): Promise<string[]> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const at = from === 'start' ? 0 : size - length;
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, at);
    const lines = buf.toString('utf8').split('\n');
    // A line cut by the limit is not a whole line.
    if (length < size) from === 'start' ? lines.pop() : lines.shift();
    return lines;
  } finally {
    await handle.close();
  }
}

/**
 * The person's first words in the conversation, and what the agent said last since their latest
 * words (so an earlier turn's answer is never taken for this one). Empty when not there.
 */
export async function antigravitySummary(file: string): Promise<{ first: string; said: string }> {
  let first = '';
  let said = '';
  try {
    // Streamed, stopping at the first words: they are near the top.
    const stream = fs.createReadStream(file, { encoding: 'utf8', end: HEAD_BYTES });
    try {
      for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
        const j = parse(line);
        if (j && (first = typedOf(j))) break;
      }
    } finally {
      stream.destroy();
    }
    for (const line of await linesOf(file, 'end', TAIL_BYTES)) {
      const j = parse(line);
      if (!j) continue;
      if (j['type'] === 'USER_INPUT') said = '';
      else said = saidOf(j) || said;
    }
  } catch {
    /* an unreadable file leaves both empty */
  }
  return { first, said };
}
