/**
 * What a permission request shows before it can be allowed.
 *
 * The PC uploads the tool's whole input as JSON (the wait's excerpt) and a one-line summary. The
 * summary alone is not enough to approve on: for a file write it is only the path. This turns the
 * input into the text the reader has to get to the end of: the command for a shell tool, the path
 * and the new contents for a write, the path and both sides of the change for an edit, and the
 * input as it is for anything else. Every member of the input ends up in `text`, except a shell
 * tool's `description`, which is the agent's stated reason and is shown beside it as `why`.
 *
 * If the excerpt is not a JSON object (it was cut or cleaned before upload, in which case the
 * wait is marked incomplete and cannot be allowed from here anyway), nothing is guessed: `text`
 * is the summary and `rest` is the excerpt as it came.
 */
export interface PermissionView {
  /** "Wants to ... on <PC>:" without the PC. */
  lead: string;
  /** The text to read to the end before Allow turns on. */
  text: string;
  /** The agent's own reason, when the tool carries one. */
  why: string | null;
  /** The excerpt as uploaded, only when it could not be read as a tool input. */
  rest: string | null;
}

function parse(excerpt: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(excerpt);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const shown = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

export function permissionView(tool: string | undefined, summary: string, excerpt: string): PermissionView {
  const input = parse(excerpt);
  if (!input || Object.keys(input).length === 0) {
    return { lead: 'Wants to run this', text: summary, why: null, rest: excerpt.trim() ? excerpt : null };
  }
  const used = new Set<string>();
  const has = (k: string): boolean => typeof input[k] === 'string';
  const take = (k: string): string => {
    used.add(k);
    return input[k] as string;
  };
  const fileKey = ['file_path', 'path', 'notebook_path'].find(has);

  let lead: string;
  let text: string;
  let why: string | null = null;
  if (has('command')) {
    lead = 'Wants to run this';
    text = take('command');
    if (has('description')) why = take('description');
  } else if (fileKey && has('content')) {
    lead = 'Wants to write this file';
    text = `${take(fileKey)}\n\n${take('content')}`;
  } else if (fileKey && (has('old_string') || has('new_string'))) {
    lead = 'Wants to change this file';
    text = `${take(fileKey)}\n\nRemove:\n${has('old_string') ? take('old_string') : ''}\n\nPut in its place:\n${has('new_string') ? take('new_string') : ''}`;
  } else {
    lead = `Wants to use ${tool ?? 'a tool'} with this`;
    text = '';
  }
  // Nothing in the request stays off the screen: whatever was not placed above is listed.
  const others = Object.keys(input).filter((k) => !used.has(k));
  if (others.length) {
    const list = others.map((k) => `${k}: ${shown(input[k])}`).join('\n');
    text = text ? `${text}\n\nAlso set:\n${list}` : list;
  }
  return { lead, text, why, rest: null };
}
