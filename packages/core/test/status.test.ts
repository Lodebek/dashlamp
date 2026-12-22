import { describe, expect, it } from 'vitest';
import {
  asksSomething,
  CAPS,
  projectSlugFromPath,
  uuid,
  validateSessionSnapshot,
  validateWaitSnapshot,
  waitDigest,
  type SessionSnapshot,
  type WaitSnapshot,
} from '../src/index.js';
import { seededRandom } from './helpers.js';

/** A GitHub-shaped token assembled at run time (see scrub.test.ts). */
const TOKEN = `gh${'p_'}${'aB3dE5fG7h'.repeat(4)}`;

describe('asksSomething', () => {
  it.each([
    'Should I proceed?',
    'Should I proceed?  \n\n',
    '**Shall I continue?**',
    'Want me to run the migration (it takes a minute)?',
    'Done with step one. Which option do you prefer?\n1. Keep it\n2. Drop it',
    'I made the change.\n\nDo you want me to also update the docs? I can do that next.',
    'Ready to deploy?\n\n```bash\nnpm run deploy\n```',
    '"Is this what you meant?"',
    'Fertig. Soll ich weitermachen\uFF1F',
  ])('true for %j', (message) => {
    expect(asksSomething(message)).toBe(true);
  });

  it.each([
    'Done. All 42 tests pass.',
    'I fixed the bug.\n\nAll tests pass.',
    'Why did it fail? The cache was stale.\n\nFixed it and the build is green.',
    'See https://example.com/search?q=1 for details.',
    'The code uses `a ? b : c` and `user?.name`.',
    'Here is the fix:\n\n```ts\nconst x = flag ? 1 : 2; // why?\n```',
    'The expression a ? b : c picks one.',
    '',
  ])('false for %j', (message) => {
    expect(asksSomething(message)).toBe(false);
  });

  it('handles CRLF line endings', () => {
    expect(asksSomething('Line one.\r\n\r\nShould I go on?\r\n')).toBe(true);
  });
});

describe('projectSlugFromPath', () => {
  it.each([
    ['C:\\Users\\Sam\\Documents\\GitHub\\orchard-api', 'orchard-api'],
    ['C:/Users/Sam/Documents/GitHub/Harbor Site', 'harbor-site'],
    ['/home/sam/My Project/', 'my-project'],
    ['/home/sam/my_repo//', 'my-repo'],
    ['\\\\server\\share\\Repo.git', 'repo'],
    ['/srv/git/dashlamp.git', 'dashlamp'],
    ['/home/sam/code/dashlamp/.git', 'dashlamp'],
    ['C:\\code\\Caf\u00e9_App', 'cafe-app'],
    ['/x/--Hello--World--', 'hello-world'],
    ['./relative/path/Thing', 'thing'],
    ['C:\\', 'project'],
    ['C:', 'project'],
    ['/', 'project'],
    ['', 'project'],
    ['/x/___', 'project'],
    ['/x/\u65e5\u672c\u8a9e', 'project'],
    ['/x/.git', 'x'],
  ])('%j becomes %j', (input, expected) => {
    expect(projectSlugFromPath(input)).toBe(expected);
  });

  it('caps the slug at 60 characters without a trailing dash', () => {
    const slug = projectSlugFromPath(`/x/${'ab-'.repeat(40)}`);
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });
});

describe('validateSessionSnapshot', () => {
  const valid = (): SessionSnapshot => ({
    session_id: uuid(),
    adapter: 'claude-code',
    project_slug: 'dashlamp',
    title: 'Fix the flaky sync test',
    status: 'NEEDS_YOU',
    current_task: 'Reading sync.ts',
    last_event_seq: 12,
    updated_at: 1_800_000_000,
  });

  it('returns an equal but separate copy of a valid snapshot', () => {
    const input = valid();
    const out = validateSessionSnapshot(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });

  it('keeps the attention fields (finish, unread, failed, ran, ready) and checks their types', () => {
    const full = { ...valid(), status: 'IDLE' as const, finished_at: 1_800_000_100, unread_since: 1_800_000_100, failed: true, ran_seconds: 700, ready: true };
    expect(validateSessionSnapshot(full)).toEqual(full);
    expect(validateSessionSnapshot({ ...valid(), unread_since: null })).toMatchObject({ unread_since: null });
    // A snapshot from a PC program without the fields is as valid as ever and gains none.
    const old = validateSessionSnapshot(valid())!;
    for (const k of ['finished_at', 'unread_since', 'failed', 'ran_seconds', 'ready']) expect(old).not.toHaveProperty(k);
    for (const bad of [{ finished_at: -1 }, { finished_at: 1.5 }, { unread_since: 'now' }, { failed: 'yes' }, { ready: 1 }, { ran_seconds: -3 }, { ran_seconds: 1e12 }]) {
      expect(validateSessionSnapshot({ ...valid(), ...bad }), JSON.stringify(bad)).toBeNull();
    }
  });

  it('drops unknown members and treats a null current_task as absent', () => {
    const out = validateSessionSnapshot({ ...valid(), current_task: null, transcript: 'secret stuff' });
    expect(out).not.toHaveProperty('transcript');
    expect(out).not.toHaveProperty('current_task');
  });

  it('cleans text: one line, sanitized, scrubbed, capped', () => {
    const out = validateSessionSnapshot({
      ...valid(),
      title: `Deploy with ${TOKEN}\nnow\u202E ${'x'.repeat(200)}`,
      current_task: 'y'.repeat(500),
    });
    expect(out?.title).not.toContain(TOKEN);
    expect(out?.title).toContain('[REDACTED:github-token]');
    expect(out?.title).not.toMatch(/[\n\u202E]/);
    expect(out?.title.length).toBeLessThanOrEqual(CAPS.title);
    expect(out?.current_task?.length).toBe(CAPS.currentTask);
  });

  it.each<[string, Record<string, unknown>]>([
    ['UNRESPONSIVE, which only the server derives', { status: 'UNRESPONSIVE' }],
    ['an unknown status', { status: 'SLEEPING' }],
    ['an unknown adapter', { adapter: 'vim' }],
    ['a slug with spaces', { project_slug: 'My Project' }],
    ['a slug with a double dash', { project_slug: 'a--b' }],
    ['a slug with a leading dash', { project_slug: '-a' }],
    ['a slug over 60 characters', { project_slug: 'a'.repeat(61) }],
    ['an uppercase session_id', { session_id: uuid().toUpperCase() }],
    ['a non-string title', { title: 5 }],
    ['a non-string current_task', { current_task: 5 }],
    ['a negative last_event_seq', { last_event_seq: -1 }],
    ['a fractional updated_at', { updated_at: 1.5 }],
  ])('rejects %s', (_label, change) => {
    expect(validateSessionSnapshot({ ...valid(), ...change })).toBeNull();
  });

  it('rejects non-objects', () => {
    expect(validateSessionSnapshot(null)).toBeNull();
    expect(validateSessionSnapshot([valid()])).toBeNull();
  });
});

describe('validateWaitSnapshot', () => {
  const base = (kind: WaitSnapshot['kind'], detail: Record<string, unknown>): Record<string, unknown> => ({
    wait_event_id: uuid(),
    session_id: uuid(),
    kind,
    answerable: true,
    assistant_excerpt: 'Should I run the migration?',
    detail,
    redactions: [],
    opened_at: 1_800_000_000,
  });

  const question = {
    question: 'Which database?',
    header: 'Database',
    options: [
      { label: 'PostgreSQL', description: 'Relational, what Amplify offers' },
      { label: 'SQLite' },
    ],
    multiSelect: false,
  };

  it('accepts a stop wait and empties its detail', () => {
    const out = validateWaitSnapshot(base('stop', { tool: 'Bash', anything: 1 }));
    expect(out?.detail).toEqual({});
    expect(out?.assistant_excerpt).toBe('Should I run the migration?');
  });

  it('accepts a stop wait with no detail at all', () => {
    const input = base('stop', {});
    delete input['detail'];
    expect(validateWaitSnapshot(input)?.detail).toEqual({});
  });

  it('accepts a permission wait and keeps only tool and summary', () => {
    const out = validateWaitSnapshot(base('permission', { tool: 'Bash', summary: 'npm test', questions: [question] }));
    expect(out?.detail).toEqual({ tool: 'Bash', summary: 'npm test' });
  });

  it('accepts a question wait', () => {
    const out = validateWaitSnapshot(base('question', { questions: [question] }));
    expect(out?.detail).toEqual({ questions: [question] });
  });

  it('scrubs the excerpt and the detail and records what fired', () => {
    const out = validateWaitSnapshot({
      ...base('permission', { tool: 'Bash', summary: `curl -H "Authorization: Bearer ${'k'.repeat(10)}${'Z9'.repeat(10)}"` }),
      assistant_excerpt: `I will push with ${TOKEN}.`,
      redactions: ['jwt'],
    });
    expect(out?.assistant_excerpt).toBe('I will push with [REDACTED:github-token].');
    expect(out?.detail.summary).toContain('[REDACTED:authorization-header]');
    expect(out?.redactions).toEqual(['jwt', 'github-token', 'authorization-header']);
  });

  it('scrubs before capping, so a secret at the cut is still removed', () => {
    const excerpt = `${'a '.repeat(1995)}${TOKEN} tail`;
    expect(excerpt.length).toBeGreaterThan(CAPS.assistantExcerpt);
    const out = validateWaitSnapshot({ ...base('stop', {}), assistant_excerpt: excerpt });
    expect(out?.assistant_excerpt.length).toBeLessThanOrEqual(CAPS.assistantExcerpt);
    expect(out?.assistant_excerpt).not.toContain('ghp_');
    expect(out?.redactions).toEqual(['github-token']);
  });

  it('keeps multi-line excerpts but strips control and bidi characters', () => {
    const out = validateWaitSnapshot({ ...base('stop', {}), assistant_excerpt: 'one\r\ntwo\u202E\u0000' });
    expect(out?.assistant_excerpt).toBe('one\ntwo');
  });

  it('drops option descriptions when the question detail is too long, and refuses if still too long', () => {
    const wordy = {
      question: 'Pick one?',
      options: Array.from({ length: 4 }, (_, i) => ({ label: `Option ${i}`, description: 'd'.repeat(300) })),
    };
    const lean = validateWaitSnapshot(base('question', { questions: [wordy, wordy] }));
    expect(lean?.detail.questions?.[0]?.options[0]).toEqual({ label: 'Option 0' });
    expect(JSON.stringify(lean?.detail).length).toBeLessThanOrEqual(CAPS.waitDetailJson);

    const huge = { question: 'q'.repeat(500), options: Array.from({ length: 8 }, (_, i) => ({ label: `${i}${'L'.repeat(119)}` })) };
    expect(validateWaitSnapshot(base('question', { questions: [huge, huge, huge, huge] }))).toBeNull();
  });

  it('always fits a permission detail within the JSON cap, even fully escaped', () => {
    const out = validateWaitSnapshot(base('permission', { tool: '"'.repeat(500), summary: '\\'.repeat(5000) }));
    expect(JSON.stringify(out?.detail).length).toBeLessThanOrEqual(CAPS.waitDetailJson);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an unknown kind', { kind: 'shell' }],
    ['a non-boolean answerable', { answerable: 'yes' }],
    ['a non-string excerpt', { assistant_excerpt: 1 }],
    ['redactions that is not an array', { redactions: 'none' }],
    ['redactions with a non-string', { redactions: [1] }],
    ['a fractional opened_at', { opened_at: 0.5 }],
    ['a bad wait_event_id', { wait_event_id: 'w1' }],
    ['a detail that is not an object', { detail: 'stuff' }],
  ])('rejects %s', (_label, change) => {
    expect(validateWaitSnapshot({ ...base('stop', {}), ...change })).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['no questions', {}],
    ['an empty question list', { questions: [] }],
    ['five questions', { questions: Array.from({ length: 5 }, () => question) }],
    ['a blank question', { questions: [{ ...question, question: '  ' }] }],
    ['no options', { questions: [{ ...question, options: [] }] }],
    ['nine options', { questions: [{ ...question, options: Array.from({ length: 9 }, (_, i) => ({ label: `o${i}` })) }] }],
    ['a blank label', { questions: [{ ...question, options: [{ label: '' }] }] }],
    ['a label of only invisible characters', { questions: [{ ...question, options: [{ label: '\u200B\u202E\u0007' }] }] }],
    ['a question of only invisible characters', { questions: [{ ...question, question: '\u2066\u200D\n\u0000' }] }],
    ['a non-boolean multiSelect', { questions: [{ ...question, multiSelect: 'yes' }] }],
    ['a numeric header', { questions: [{ ...question, header: 3 }] }],
  ])('rejects a question wait with %s', (_label, detail) => {
    expect(validateWaitSnapshot(base('question', detail))).toBeNull();
  });

  it('rejects a permission wait whose tool is not a string', () => {
    expect(validateWaitSnapshot(base('permission', { tool: 7 }))).toBeNull();
  });
});

describe('validateWaitSnapshot: incomplete', () => {
  const permission = (excerpt: string, summary: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    wait_event_id: uuid(),
    session_id: uuid(),
    kind: 'permission',
    answerable: true,
    assistant_excerpt: excerpt,
    detail: { tool: 'Bash', summary },
    redactions: [],
    opened_at: 1_800_000_000,
    ...extra,
  });

  it('is false when every text arrives whole', () => {
    expect(validateWaitSnapshot(permission('{\n  "command": "npm test"\n}', 'Bash: npm test'))?.incomplete).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an excerpt longer than its cap', permission('x'.repeat(CAPS.assistantExcerpt + 1), 'Bash: ok')],
    ['a summary longer than its cap', permission('{}', `Bash: ${'y'.repeat(900)}`)],
    ['a tool name longer than its cap', { ...permission('{}', 'ok'), detail: { tool: 'T'.repeat(101), summary: 'ok' } }],
    ['a secret in the excerpt', permission(`{ "token": "${TOKEN}" }`, 'Bash: ok')],
    ['a secret in the summary', permission('{}', `Bash: git push https://x:${TOKEN}@github.com/a/b`)],
    ['an invisible character in the summary', permission('{}', 'Bash: rm -rf ./build\u200B')],
    ['a bidi override in the excerpt', permission('{ "command": "ls \u202Etxt.exe" }', 'Bash: ok')],
    ['incomplete already true', permission('{}', 'Bash: ok', { incomplete: true })],
  ])('is true for %s', (_label, input) => {
    expect(validateWaitSnapshot(input)?.incomplete).toBe(true);
  });

  it('is true for a question whose option descriptions had to be dropped', () => {
    const wordy = { question: 'Pick?', options: Array.from({ length: 4 }, (_, i) => ({ label: `O${i}`, description: 'd'.repeat(300) })) };
    const out = validateWaitSnapshot({ ...permission('Pick?', ''), kind: 'question', detail: { questions: [wordy, wordy] } });
    expect(out?.incomplete).toBe(true);
  });

  it('rejects an incomplete that is not a boolean, and treats a missing one as false', () => {
    expect(validateWaitSnapshot(permission('{}', 'ok', { incomplete: 'no' }))).toBeNull();
    expect(validateWaitSnapshot(permission('{}', 'ok', { incomplete: undefined }))?.incomplete).toBe(false);
  });
});

describe('validateWaitSnapshot: a second pass changes nothing (what the server does to a PC upload)', () => {
  const NPM = `npm_${'Ab3dE5fG7h'.repeat(3)}Ab3dE5`; // a 40-character npm-shaped token
  const PIECES = [
    'word ', 'C:\\Users\\x\\file.ts ', '\n', '\r\n', '\t', '\u200B', '\u202E', '\u0000', '\uD800', '\uD83D\uDE00',
    'e\u0301', '\u2026', 'password = "', 'Bearer ', TOKEN, NPM, `${NPM}xyzXYZ123`, '[REDACTED:github-token]',
    'https://user:pw@example.com ', '"', '\\', '?', '`', '  ',
  ];

  function randomText(rand: () => number, min: number): string {
    let s = '';
    while (s.length < min) s += PIECES[Math.floor(rand() * PIECES.length)];
    return s.slice(0, min + Math.floor(rand() * 40));
  }

  it('is a fixed point for 600 random waits, text near and past every cap', async () => {
    const rand = seededRandom(20261219);
    for (let i = 0; i < 600; i++) {
      const kind = (['stop', 'permission', 'question'] as const)[i % 3]!;
      const detail =
        kind === 'permission'
          ? { tool: randomText(rand, 90), summary: randomText(rand, 780) }
          : kind === 'question'
            ? { questions: [{ question: randomText(rand, 120), header: randomText(rand, 30), options: [{ label: `L${randomText(rand, 60)}`, description: randomText(rand, 100) }] }] }
            : {};
      const first = validateWaitSnapshot({
        wait_event_id: uuid(),
        session_id: uuid(),
        kind,
        answerable: rand() < 0.5,
        assistant_excerpt: randomText(rand, CAPS.assistantExcerpt - 60),
        detail,
        redactions: [],
        opened_at: 1_800_000_000,
      });
      if (!first) continue;
      // As stored and served: detail goes through JSON text, and back.
      const relayed = JSON.parse(JSON.stringify(first)) as WaitSnapshot;
      const second = validateWaitSnapshot(relayed);
      expect(second).toEqual(first);
      expect(await waitDigest(second!)).toBe(await waitDigest(first));
    }
  });

  it('re-scrubs a token that a cut made recognisable, so the result is still a fixed point', () => {
    // A 46-character npm_ string is not a token; cut to exactly 40 characters plus the ellipsis it would be.
    const excerpt = `${'a'.repeat(CAPS.assistantExcerpt - 42)} ${NPM}xyzXYZ`;
    const first = validateWaitSnapshot({ ...base(), assistant_excerpt: excerpt });
    expect(first?.assistant_excerpt).not.toContain('npm_');
    expect(validateWaitSnapshot(first)).toEqual(first);
  });

  function base(): Record<string, unknown> {
    return { wait_event_id: uuid(), session_id: uuid(), kind: 'stop', answerable: true, assistant_excerpt: '', detail: {}, redactions: [], opened_at: 1 };
  }
});
