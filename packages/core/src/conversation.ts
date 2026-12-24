/**
 * Turning a Claude Code transcript (one JSON object per line) into the conversation a person
 * would recognise: what they said, what the agent said, and one short line for each thing the
 * agent did. Everything else in the file (internal records, tool output, thinking, text the
 * editor or a hook added around a prompt) is left out.
 *
 * Pure text in, plain objects out: the PC program reads the file and seals the result for the
 * person's own devices (see seal.ts), so none of this text is readable by the cloud.
 */
import { START_FRAME_RE } from './start.js';
import { canonicalJson } from './canonical.js';
import { utf8 } from './encoding.js';
import { PRODUCT } from './types.js';
import { isPlainObject } from './util.js';

export interface ConversationTurn {
  /** `you`: the person. `agent`: the assistant. */
  who: 'you' | 'agent';
  text: string;
  /** Unix seconds of the first line of the turn, or null when the transcript did not say. */
  at: number | null;
  /** For an agent turn: one short line for each thing it did ("Ran a command: build the app"). */
  did?: string[];
  /** For a `you` turn that came through DashLamp: the name of the device that sent it. */
  via?: string;
}

/** One sealed page of a conversation, before sealing. */
export interface ConversationPage {
  v: 1;
  /** Index of the first turn in this page, counted from the start of the conversation. */
  first: number;
  /** How many turns the conversation has. */
  total: number;
  turns: ConversationTurn[];
}

export const CONVERSATION_PURPOSE = `${PRODUCT.slug}-conversation-v1`;
/** The most text one page carries, in UTF-8 bytes, before sealing (so a sealed page stays far below the upload limit in any language). */
export const CONVERSATION_PAGE_CHARS = 48_000;
/** A single turn longer than this is cut, with a note saying so. */
export const CONVERSATION_TURN_CHARS = 24_000;
const DID_MAX = 12;
const DID_CHARS = 120;

/** The string both ends authenticate a sealed page against (see sealFor's `context`). */
export function conversationContext(c: { session_id: string; pc_device_id: string; first: number; total: number }): string {
  return canonicalJson({ purpose: CONVERSATION_PURPOSE, session_id: c.session_id, pc_device_id: c.pc_device_id, first: c.first, total: c.total });
}

/** Blocks the editor, the harness or a hook wraps around a prompt. A whole block is dropped. */
const WRAPPER_TAGS = [
  'system-reminder',
  'browser_instruction',
  'ide_opened_file',
  'ide_selection',
  'ide_diagnostics',
  'task-notification',
  'agent-message',
  'command-name',
  'command-message',
  'command-args',
  'local-command-stdout',
  'local-command-stderr',
  'local-command-caveat',
  'user-prompt-submit-hook',
];
const WRAPPER_RE = new RegExp(`<(${WRAPPER_TAGS.join('|')})>[\\s\\S]*?</\\1>`, 'g');
/**
 * `turnOrigin` values of user lines the harness wrote in the person's place. Lines typed in an
 * editor say "human", lines sent through the SDK or the command line say "sdk", older files say
 * nothing; all of those are the person.
 */
const NOT_THE_PERSON: ReadonlySet<string> = new Set(['peer', 'task_notification']);
/** How a reply that came through DashLamp reads in the transcript (see replyTextForAgent). */
const REMOTE_REPLY_RE = /Reply from ([^\n(]{1,80}?) \(signed on the user's paired device and verified on this computer\):\s*\n?([\s\S]*?)\s*(?:<\/system-reminder>|$)/;

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function baseName(p: unknown): string {
  return typeof p === 'string' ? (p.split(/[\\/]/).pop() ?? '') : '';
}

/** One short line for something the agent did. Never the contents: a name and what it was for. */
function didLine(name: string, input: unknown): string {
  const i = isPlainObject(input) ? input : {};
  const str = (k: string): string => (typeof i[k] === 'string' ? (i[k] as string) : '');
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return oneLine(`Ran a command${str('description') ? `: ${str('description')}` : ''}`, DID_CHARS);
    case 'Read':
      return oneLine(`Read ${baseName(i['file_path']) || 'a file'}`, DID_CHARS);
    case 'Edit':
    case 'NotebookEdit':
      return oneLine(`Edited ${baseName(i['file_path'] ?? i['notebook_path']) || 'a file'}`, DID_CHARS);
    case 'Write':
      return oneLine(`Wrote ${baseName(i['file_path']) || 'a file'}`, DID_CHARS);
    case 'Grep':
    case 'Glob':
      return 'Searched the files';
    case 'WebSearch':
    case 'WebFetch':
      return 'Looked something up on the web';
    case 'Agent':
    case 'Task':
      return oneLine(`Started a helper agent${str('description') ? `: ${str('description')}` : ''}`, DID_CHARS);
    default:
      return oneLine(`Used ${name.replace(/^mcp__/, '').replace(/__/g, ': ')}`, DID_CHARS);
  }
}

/** The text of an AskUserQuestion call, as the agent's words. */
function questionText(input: unknown): string {
  if (!isPlainObject(input) || !Array.isArray(input['questions'])) return '';
  const out: string[] = [];
  for (const q of input['questions']) {
    if (!isPlainObject(q) || typeof q['question'] !== 'string') continue;
    const options = Array.isArray(q['options'])
      ? q['options'].map((o) => (isPlainObject(o) && typeof o['label'] === 'string' ? `- ${oneLine(o['label'], 200)}` : '')).filter(Boolean)
      : [];
    out.push([q['question'].trim(), ...options].join('\n'));
  }
  return out.join('\n\n');
}

/** What the person typed, with every wrapped block removed. */
function typedText(raw: string): string {
  return raw.replace(WRAPPER_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** `"Red or blue?"="Blue"` reads as `Blue`; several answers read as one `question: answer` line each. */
function pickedAnswers(raw: string): string {
  const pairs = [...raw.matchAll(/"([^"\n]*)"="([^"\n]*)"/g)];
  if (!pairs.length) return raw;
  return pairs.length === 1 ? pairs[0]![2]! : pairs.map((p) => `${p[1]}: ${p[2]}`).join('\n');
}

function cut(text: string): string {
  return text.length > CONVERSATION_TURN_CHARS ? `${text.slice(0, CONVERSATION_TURN_CHARS)}\n\n[The rest of this message is not shown here.]` : text;
}

function seconds(ts: unknown): number | null {
  if (typeof ts !== 'string') return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Reads transcript lines in order and builds the turns. Feed it every line of the file, or the
 * lines of its tail (a turn whose start was before the tail simply begins where the tail does).
 * Lines that are not valid JSON are skipped, so a line still being written does no harm.
 */
export class ConversationReader {
  private readonly out: ConversationTurn[] = [];
  /** tool_use id of each open AskUserQuestion call, so its result can be shown as the person's answer. */
  private readonly asked = new Set<string>();

  push(line: string): void {
    if (!line || line.charCodeAt(0) !== 123) return;
    let j: unknown;
    try {
      j = JSON.parse(line);
    } catch {
      return;
    }
    if (!isPlainObject(j) || j['isSidechain'] === true || j['isMeta'] === true || j['isCompactSummary'] === true) return;
    const type = j['type'];
    if (type !== 'user' && type !== 'assistant') return;
    const message = j['message'];
    if (!isPlainObject(message)) return;
    const at = seconds(j['timestamp']);
    const content = message['content'];
    const blocks: unknown[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    if (type === 'assistant') this.agent(blocks, at);
    else this.person(blocks, at, !NOT_THE_PERSON.has(j['turnOrigin'] as string));
  }

  private agent(blocks: unknown[], at: number | null): void {
    for (const b of blocks) {
      if (!isPlainObject(b)) continue;
      if (b['type'] === 'text' && typeof b['text'] === 'string' && b['text'].trim()) this.addAgent(b['text'].trim(), null, at);
      else if (b['type'] === 'tool_use' && typeof b['name'] === 'string') {
        if (b['name'] === 'AskUserQuestion') {
          if (typeof b['id'] === 'string') this.asked.add(b['id']);
          const q = questionText(b['input']);
          if (q) this.addAgent(q, null, at);
        } else this.addAgent('', didLine(b['name'], b['input']), at);
      }
    }
  }

  private addAgent(text: string, did: string | null, at: number | null): void {
    let last = this.out[this.out.length - 1];
    if (!last || last.who !== 'agent') {
      last = { who: 'agent', text: '', at };
      this.out.push(last);
    }
    if (text) last.text = cut(last.text ? `${last.text}\n\n${text}` : text);
    if (did) {
      const list = (last.did ??= []);
      if (list[list.length - 1] !== did) {
        if (list.length < DID_MAX) list.push(did);
        else if (list.length === DID_MAX) list.push('…and more');
      }
    }
  }

  /** `typed` is false for a line the harness wrote in the person's place (another agent's message, a task notice). */
  private person(blocks: unknown[], at: number | null, typed_: boolean): void {
    const typed: string[] = [];
    for (const b of blocks) {
      if (!isPlainObject(b)) continue;
      if (b['type'] === 'text' && typeof b['text'] === 'string') {
        const remote = REMOTE_REPLY_RE.exec(b['text']);
        if (remote && remote[2]?.trim()) {
          this.out.push({ who: 'you', text: cut(remote[2].trim()), at, via: remote[1]!.trim() });
          continue;
        }
        // The first words of a session started from a device: shown as that person's words, not the framing line.
        const started = START_FRAME_RE.exec(b['text']);
        if (started && started[2]?.trim()) {
          this.out.push({ who: 'you', text: cut(started[2].trim()), at, via: started[1]!.trim() });
          continue;
        }
        const t = typed_ ? typedText(b['text']) : '';
        if (t) typed.push(t);
      } else if (b['type'] === 'tool_result' && typeof b['tool_use_id'] === 'string' && this.asked.delete(b['tool_use_id'])) {
        const c = b['content'];
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (isPlainObject(x) && typeof x['text'] === 'string' ? x['text'] : '')).join('\n') : '';
        const answer = pickedAnswers(text.replace(/^Your questions have been answered:\s*/i, '').replace(/\.?\s*You can now continue[\s\S]*$/i, '').trim());
        if (answer && b['is_error'] !== true) this.out.push({ who: 'you', text: cut(answer), at });
      }
    }
    if (typed.length) this.out.push({ who: 'you', text: cut(typed.join('\n\n')), at });
  }

  /** The turns read so far. An agent turn with nothing to show (no text, nothing done) is left out. */
  turns(): ConversationTurn[] {
    return this.out.filter((t) => t.text || (t.did && t.did.length));
  }
}

function sizeOf(t: ConversationTurn): number {
  return utf8(t.text).length + (t.did ? t.did.reduce((n, d) => n + utf8(d).length + 4, 0) : 0) + 40;
}

/**
 * The page of turns that ends just before index `before` (default: the end), as many as fit in
 * CONVERSATION_PAGE_CHARS, always at least one.
 */
export function conversationPage(turns: readonly ConversationTurn[], before?: number): ConversationPage {
  const end = Math.max(0, Math.min(turns.length, before ?? turns.length));
  let first = end;
  let size = 0;
  while (first > 0) {
    const next = sizeOf(turns[first - 1]!);
    if (first < end && size + next > CONVERSATION_PAGE_CHARS) break;
    size += next;
    first--;
  }
  return { v: 1, first, total: turns.length, turns: turns.slice(first, end) };
}

/** True when `x` is a conversation page as conversationPage makes it. For the reading end, after opening. */
export function isConversationPage(x: unknown): x is ConversationPage {
  if (!isPlainObject(x) || x['v'] !== 1) return false;
  if (!Number.isInteger(x['first']) || !Number.isInteger(x['total']) || !Array.isArray(x['turns'])) return false;
  return x['turns'].every(
    (t) =>
      isPlainObject(t) &&
      (t['who'] === 'you' || t['who'] === 'agent') &&
      typeof t['text'] === 'string' &&
      (t['at'] === null || typeof t['at'] === 'number') &&
      (t['did'] === undefined || (Array.isArray(t['did']) && t['did'].every((d) => typeof d === 'string'))) &&
      (t['via'] === undefined || typeof t['via'] === 'string'),
  );
}
