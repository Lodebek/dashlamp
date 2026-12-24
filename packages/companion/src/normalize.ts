import path from 'node:path';
import type { AdapterId, HookEvent, HookRequest, QuestionSpec } from '@dashlamp/core';
import { isPlainObject } from './fsutil.js';

const ADAPTERS: readonly AdapterId[] = ['claude-code', 'antigravity', 'codex', 'cursor', 'copilot'];
const EVENTS: readonly HookEvent[] = [
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
  'PermissionRequest',
  'AskUserQuestion',
  'Notification',
  'SessionEnd',
];

/** Checks the shape of a request read from the pipe. */
export function parseHookRequest(v: unknown): HookRequest | null {
  if (!isPlainObject(v) || v.t !== 'hook') return null;
  if (!ADAPTERS.includes(v.adapter as AdapterId)) return null;
  if (!EVENTS.includes(v.event as HookEvent)) return null;
  if (!isPlainObject(v.payload)) return null;
  const mode = v.mode === 'rewake' ? 'rewake' : v.mode === 'block' ? 'block' : v.mode === 'listen' ? 'listen' : undefined;
  return {
    t: 'hook',
    adapter: v.adapter as AdapterId,
    event: v.event as HookEvent,
    ...(mode ? { mode } : {}),
    payload: v.payload,
  };
}

/** The fields the companion uses, read from whichever tool's payload format. */
export interface HookFacts {
  toolSessionId: string | null;
  cwd: string | null;
  /** UserPromptSubmit. */
  prompt?: string;
  /** The person's latest words, from a tool that has no prompt event and sends them with its other events. */
  latestPrompt?: string;
  /** Antigravity: the person's first words in the conversation, from its transcript. */
  firstPrompt?: string;
  /** Antigravity: the conversation file the hook named, once checked (antigravity-transcript.ts). Never uploaded. */
  brainTranscript?: string;
  /** Antigravity: the top-level conversation, when this one is a helper's. Recorded, not used yet. */
  rootSessionId?: string;
  /** Stop: the tool says this turn was continued by a Stop hook, so latestPrompt may be the earlier one again. */
  continued?: boolean;
  /** Stop: what the agent last said. Empty when the tool does not provide it. */
  lastMessage?: string;
  /** A title the tool already gave the session. */
  sessionTitle?: string;
  /** SessionStart: startup | resume | clear | compact | fork. */
  source?: string;
  /** Claude Code: the session's transcript file, kept only if it looks like one. Never uploaded. */
  transcriptPath?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  questions?: QuestionSpec[];
  notificationType?: string;
  /** True when the payload itself shows the user acted at the desk (e.g. cancelled the agent). */
  deskSignal?: boolean;
  /**
   * Stop: true when the tool says this stop is not the agent waiting for the person, so a phone
   * must not be offered an answer (it is still recorded, read-only).
   */
  notWaiting?: boolean;
}

function str(v: unknown, max = 200_000): string | undefined {
  return typeof v === 'string' ? v.slice(0, max) : undefined;
}

function idString(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= 200 ? s : null;
}

/**
 * Reads AskUserQuestion's questions. Anything not matching the documented shape is dropped; the
 * strings are length-limited here and scrubbed later.
 */
export function readQuestions(v: unknown): QuestionSpec[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: QuestionSpec[] = [];
  // At most 4 questions of at most 8 options: what core's upload validator accepts. Blank
  // questions and labels are dropped for the same reason.
  for (const q of v.slice(0, 4)) {
    if (!isPlainObject(q) || typeof q.question !== 'string' || q.question.trim() === '' || !Array.isArray(q.options)) continue;
    const options = q.options
      .filter((o): o is Record<string, unknown> => isPlainObject(o) && typeof o.label === 'string' && o.label.trim() !== '')
      .slice(0, 8)
      .map((o) => ({
        label: (o.label as string).slice(0, 500),
        ...(typeof o.description === 'string' ? { description: o.description.slice(0, 1000) } : {}),
      }));
    out.push({
      question: q.question.slice(0, 2000),
      ...(typeof q.header === 'string' ? { header: q.header.slice(0, 200) } : {}),
      options,
      ...(typeof q.multiSelect === 'boolean' ? { multiSelect: q.multiSelect } : {}),
    });
  }
  return out;
}

/** An absolute path to a .jsonl file of at most 1024 characters, or undefined. */
export function transcriptPathOf(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length === 0 || v.length > 1024 || !v.toLowerCase().endsWith('.jsonl')) return undefined;
  return path.posix.isAbsolute(v) || path.win32.isAbsolute(v) ? v : undefined;
}

/**
 * What the person typed, without the blocks an editor or extension puts around it. The VS Code
 * panel sends prompts like "<browser_instruction>...</browser_instruction>\nthe real text"
 * (seen December 19, 2026), and the first line of that is not a title anyone wrote. Only paired
 * tags whose name has an underscore or a hyphen are removed (browser_instruction, system-reminder,
 * ide_selection); ordinary HTML such as <div> in a prompt is left alone.
 */
export function typedPart(prompt: string): string {
  let out = prompt;
  for (let i = 0; i < 20; i++) {
    const next = out.replace(/<([a-z][a-z0-9]*[_-][a-z0-9_-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, '');
    if (next === out) break;
    out = next;
  }
  return out.trim();
}

/**
 * Antigravity's lastUserInput as the person typed it. The docs do not say whether it can arrive
 * inside a <USER_REQUEST> wrapper; if it does, the words are inside it.
 */
export function userInput(v: unknown): string | undefined {
  const raw = str(v)?.slice(0, 20_000);
  if (raw === undefined) return undefined;
  return /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(raw)?.[1] ?? raw;
}

export function hookFacts(adapter: AdapterId, payload: Record<string, unknown>): HookFacts {
  if (adapter === 'antigravity') {
    // Antigravity: camelCase. No last message in the payload (the daemon reads it from the
    // transcript the payload names), no prompt event, no conversation title. lastUserInput is the
    // latest prompt: it names a session with no readable transcript, and is not a desk signal.
    //
    // Not waiting for the person (docs, antigravity.google/docs/hooks): fullyIdle false means
    // background commands or tasks are still running; MAX_FORCED_INVOCATIONS means Antigravity
    // ended the loop at its own cap on hook continuations, and a phone `continue` would fight it.
    // A missing fullyIdle (the docs mark it required) counts as idle.
    //
    // continuationActive (this turn was already continued by a Stop hook) is deliberately not a
    // reason: the person may answer each stop in turn from the phone. The docs' warning is about
    // hooks that continue on their own; DashLamp continues only with a reply signed on the phone
    // for that very stop, accepted once (daemon.ts processOne), so it cannot loop by itself.
    const workspace = Array.isArray(payload.workspacePaths) ? str(payload.workspacePaths[0]) : undefined;
    return {
      toolSessionId: idString(payload.conversationId),
      cwd: str(payload.cwd, 4000) ?? workspace ?? null,
      lastMessage: '',
      latestPrompt: userInput(payload.lastUserInput),
      // executionNum is the reliable sign: some builds leave continuationActive false after a continue.
      continued: payload.continuationActive === true || (typeof payload.executionNum === 'number' && payload.executionNum > 0),
      ...(idString(payload.rootConversationId) ? { rootSessionId: idString(payload.rootConversationId)! } : {}),
      deskSignal: payload.terminationReason === 'USER_CANCELED',
      notWaiting: payload.fullyIdle === false || payload.terminationReason === 'MAX_FORCED_INVOCATIONS',
    };
  }
  // Claude Code (and the default for tools that copy its format).
  const toolInput = isPlainObject(payload.tool_input) ? payload.tool_input : undefined;
  return {
    toolSessionId: idString(payload.session_id),
    cwd: str(payload.cwd, 4000) ?? null,
    prompt: str(payload.prompt),
    lastMessage: str(payload.last_assistant_message) ?? '',
    sessionTitle: str(payload.session_title, 1000),
    ...(transcriptPathOf(payload.transcript_path) ? { transcriptPath: transcriptPathOf(payload.transcript_path)! } : {}),
    source: str(payload.source, 40),
    toolName: str(payload.tool_name, 200),
    ...(toolInput ? { toolInput } : {}),
    questions: readQuestions(toolInput?.questions),
    notificationType: str(payload.notification_type, 80),
  };
}

/** Adapters whose prompt and session-start hooks can add text to the agent's context. */
export function canInjectContext(adapter: AdapterId): boolean {
  return adapter === 'claude-code';
}

/** A short, human summary of what a tool wants to do (scrubbed later, before upload). */
export function permissionSummary(toolName: string | undefined, input: Record<string, unknown> | undefined): string {
  const name = toolName ?? 'a tool';
  if (!input) return name;
  const pick = (k: string): string | undefined => (typeof input[k] === 'string' ? (input[k] as string) : undefined);
  const target = pick('command') ?? pick('file_path') ?? pick('path') ?? pick('url') ?? pick('pattern') ?? pick('description');
  return target ? `${name}: ${target}` : name;
}

/** The full tool input as text, for the phone to show before allowing. */
export function permissionExcerpt(input: Record<string, unknown> | undefined): string {
  if (!input) return '';
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return '';
  }
}

/** The questions as plain text, for the excerpt. */
export function questionsExcerpt(questions: QuestionSpec[] | undefined): string {
  if (!questions) return '';
  return questions
    .map((q) => `${q.question}\n${q.options.map((o) => `- ${o.label}${o.description ? `: ${o.description}` : ''}`).join('\n')}`)
    .join('\n\n');
}

/** The folder name of a working directory, Windows or POSIX. */
export function folderName(cwd: string | null): string {
  if (!cwd) return 'session';
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? 'session';
}
