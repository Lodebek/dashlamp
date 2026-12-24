import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeCompanion, runHook, testPipePath } from './helpers.mjs';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hook.mjs');
let companion = null;
afterEach(async () => {
  await companion?.close();
  companion = null;
});

const off = { CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: '', DASHLAMP_CONNECT: '' };
const cases = [
  ['print mode', { CLAUDE_CODE_SESSION_ATTENDED: '0', CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, false],
  ['print mode under an inherited editor entry point', { CLAUDE_CODE_SESSION_ATTENDED: '0', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }, false],
  ['no attended variable, an SDK entry point', { CLAUDE_CODE_ENTRYPOINT: 'sdk-py' }, false],
  ['a terminal', { CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' }, true],
  ['an older Claude Code that says neither', {}, true],
  ['print mode that opted in', { CLAUDE_CODE_SESSION_ATTENDED: '0', DASHLAMP_CONNECT: '1' }, true],
];

describe('a run with nobody at it is left alone', () => {
  for (const [name, env, reports] of cases) {
    it(name, async () => {
      const pipe = testPipePath();
      companion = await fakeCompanion(pipe, () => ({ t: 'result', action: 'pass' }));
      for (const event of ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Stop', 'SessionEnd']) {
        const r = await runHook(HOOK, [event], { session_id: 'a1', tool_name: 'Bash' }, { ...off, DASHLAMP_PIPE: pipe, ...env });
        expect([r.code, r.stdout, r.stderr]).toEqual([0, '', '']);
      }
      expect(companion.requests.length).toBe(reports ? 5 : 0);
    });
  }
});
