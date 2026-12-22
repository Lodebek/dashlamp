import { describe, expect, it } from 'vitest';
import { permissionView } from '../src/lib/permission-view';

const j = (o: unknown) => JSON.stringify(o, null, 2);

describe('what a permission request shows before Allow', () => {
  it('a shell command: the command to read, the stated reason beside it', () => {
    const v = permissionView('Bash', 'Bash: npm test', j({ command: 'npm test', description: 'Run the tests' }));
    expect(v).toEqual({ lead: 'Wants to run this', text: 'npm test', why: 'Run the tests', rest: null });
  });

  it('a file write: the path and every line of the new contents', () => {
    const v = permissionView('Write', 'Write: C:\\p\\a.txt', j({ file_path: 'C:\\p\\a.txt', content: 'one\ntwo' }));
    expect(v.lead).toBe('Wants to write this file');
    expect(v.text).toBe('C:\\p\\a.txt\n\none\ntwo');
    expect(v.why).toBeNull();
  });

  it('an edit: the path, what goes and what replaces it, and any other setting', () => {
    const v = permissionView('Edit', 'Edit: a.ts', j({ file_path: 'a.ts', old_string: 'x = 1', new_string: 'x = 2', replace_all: true }));
    expect(v.lead).toBe('Wants to change this file');
    expect(v.text).toContain('a.ts');
    expect(v.text).toContain('Remove:\nx = 1');
    expect(v.text).toContain('Put in its place:\nx = 2');
    expect(v.text).toContain('Also set:\nreplace_all: true');
  });

  it('nothing in the input is left off the screen', () => {
    const input = { command: 'sleep 5', description: 'Wait', timeout: 9000, run_in_background: true, nested: { a: [1, 2] } };
    const v = permissionView('Bash', 'Bash: sleep 5', j(input));
    for (const k of ['timeout: 9000', 'run_in_background: true', 'nested:']) expect(v.text).toContain(k);
    expect(v.why).toBe('Wait');
  });

  it('another tool: its whole input', () => {
    const v = permissionView('WebFetch', 'WebFetch: https://example.com', j({ url: 'https://example.com', prompt: 'Summarise' }));
    expect(v.lead).toBe('Wants to use WebFetch with this');
    expect(v.text).toBe('url: https://example.com\nprompt: Summarise');
  });

  it('a description on a tool that is not a shell is part of the request, not a reason', () => {
    const v = permissionView('Agent', 'Agent: tidy up', j({ description: 'tidy up', prompt: 'Delete the old logs' }));
    expect(v.why).toBeNull();
    expect(v.text).toContain('description: tidy up');
    expect(v.text).toContain('prompt: Delete the old logs');
  });

  it('an excerpt that is not a tool input (cut or cleaned before upload): nothing is guessed', () => {
    const cut = '{\n  "command": "echo hi && rm -rf ./bu';
    expect(permissionView('Bash', 'Bash: echo hi', cut)).toEqual({ lead: 'Wants to run this', text: 'Bash: echo hi', why: null, rest: cut });
    expect(permissionView('Bash', 'Bash', '')).toEqual({ lead: 'Wants to run this', text: 'Bash', why: null, rest: null });
    expect(permissionView('Bash', 'Bash', '[1,2]').rest).toBe('[1,2]');
  });
});
