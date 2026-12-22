import { describe, expect, it } from 'vitest';
import { base64url, PRODUCT, SCRUB_RULES, scrub, utf8 } from '../src/index.js';
import { seededRandom } from './helpers.js';

/*
 * Every secret-shaped value below is assembled at run time from harmless pieces, so this file
 * never contains a literal that a repository secret scanner would flag.
 */
const ALNUM = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW0xYzC';
const B64 = `${ALNUM}+/`;
const URLSAFE = `${ALNUM}-_`;
function fake(prefix: string, length: number, alphabet = ALNUM): string {
  let out = prefix;
  for (let i = 0; i < length; i++) out += alphabet.charAt((i * 7 + 3) % alphabet.length);
  return out;
}
const BEGIN = (label: string) => `-----BEGIN ${label}-----`;
const END = (label: string) => `-----END ${label}-----`;
const PRIV = ['PRIVATE', 'KEY'].join(' ');
const JWT = [
  base64url.encode(utf8('{"alg":"HS256","typ":"JWT"}')),
  base64url.encode(utf8('{"sub":"1234567890","name":"Test User","iat":1516239022}')),
  fake('', 43, URLSAFE),
].join('.');
const AWS_KEY_ID = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
const AWS_SECRET = fake('', 40, B64);
const SLACK = ['xox', 'b-123456789012-1234567890123-', fake('', 24)].join('');
const APP_TOKEN = `${PRODUCT.tokenPrefix}_pc_0123456789abcdef_${fake('', 43, URLSAFE)}_${fake('', 12, URLSAFE)}`;

interface RuleCase {
  /** Text containing one secret. */
  positive: string;
  /** The secret itself: must be gone after scrubbing. */
  secret: string;
  /** Context that must survive. */
  kept: string[];
  /** A near miss: nothing in it may be redacted. */
  negative: string;
}

const CASES: Record<string, RuleCase> = {
  'private-key': {
    positive: `Here is the key:\n${BEGIN(`RSA ${PRIV}`)}\n${fake('MIIE', 60, B64)}\n${fake('', 64, B64)}\n${END(`RSA ${PRIV}`)}\nDone.`,
    secret: fake('MIIE', 60, B64),
    kept: ['Here is the key:\n', '\nDone.'],
    negative: `${BEGIN('PUBLIC KEY')}\n${fake('MFkw', 60, B64)}\n${END('PUBLIC KEY')}\n${BEGIN('CERTIFICATE')}`,
  },
  'url-credentials': {
    positive: `DATABASE_URL=postgres://admin:${fake('', 16)}@db.internal:5432/app`,
    secret: `admin:${fake('', 16)}`,
    kept: ['DATABASE_URL=postgres://', '@db.internal:5432/app'],
    negative: 'Docs: postgres://db.internal:5432/app, mail user@example.com, clone git@github.com:org/repo.git',
  },
  'anthropic-key': {
    positive: `ANTHROPIC_API_KEY=${fake('sk-ant-api03-', 90, URLSAFE)}`,
    secret: fake('sk-ant-api03-', 90, URLSAFE),
    kept: ['ANTHROPIC_API_KEY='],
    negative: 'Prefix sk-ant-short is not a key.',
  },
  'openai-key': {
    positive: `client = OpenAI(api_key="${fake('sk-proj-', 60, URLSAFE)}")`,
    secret: fake('sk-proj-', 60, URLSAFE),
    kept: ['client = OpenAI(api_key="', '")'],
    negative: 'The risk-assessment-for-the-new-deployment-pipeline and sk-learn-style estimators.',
  },
  'stripe-key': {
    positive: `STRIPE_SECRET_KEY=${fake('sk_live_', 24)}`,
    secret: fake('sk_live_', 24),
    kept: ['STRIPE_SECRET_KEY='],
    negative: `sk_live_short and ${fake('pk_demo_', 24)}`,
  },
  'stripe-webhook-secret': {
    positive: `endpoint secret ${fake('whsec_', 32)} rotated`,
    secret: fake('whsec_', 32),
    kept: ['endpoint secret ', ' rotated'],
    negative: 'Prefix whsec_short is too short.',
  },
  'github-token': {
    positive: `git clone https://${fake('ghp_', 36)}@github.com/org/repo`,
    secret: fake('ghp_', 36),
    kept: ['git clone https://', '@github.com/org/repo'],
    negative: 'ghp_short and gh_pages_branch_name_is_long_enough_here',
  },
  'slack-token': {
    positive: `SLACK_BOT_TOKEN=${SLACK}`,
    secret: SLACK,
    kept: ['SLACK_BOT_TOKEN='],
    negative: 'xoxb-123 and xoxo-gossip-girl-fan-club',
  },
  'google-api-key': {
    positive: `maps?key=${fake('AIza', 35, URLSAFE)}&v=3`,
    secret: fake('AIza', 35, URLSAFE),
    kept: ['maps?key=', '&v=3'],
    negative: `${fake('AIza', 34, URLSAFE)} is one short`,
  },
  'aws-access-key-id': {
    positive: `aws_access_key_id = ${AWS_KEY_ID}`,
    secret: AWS_KEY_ID,
    kept: ['aws_access_key_id = '],
    negative: `${AWS_KEY_ID.slice(0, -1)} is one short, ${AWS_KEY_ID.toLowerCase()} is lowercase`,
  },
  'aws-secret-access-key': {
    positive: `aws_secret_access_key = ${AWS_SECRET}`,
    secret: AWS_SECRET,
    kept: ['aws_secret_access_key = '],
    negative: `A 40-character value with no name: ${AWS_SECRET}`,
  },
  'npm-token': {
    positive: `//registry.npmjs.org/:_authToken=${fake('npm_', 36)}`,
    secret: fake('npm_', 36),
    kept: ['//registry.npmjs.org/:_authToken='],
    negative: 'npm_config_registry=https://registry.npmjs.org/',
  },
  [`${PRODUCT.slug}-token`]: {
    positive: `Authorization: Bearer ${APP_TOKEN}`,
    secret: APP_TOKEN,
    kept: ['Authorization: Bearer '],
    negative: `${PRODUCT.tokenPrefix}_unknown_0123456789abcdef and ${PRODUCT.tokenPrefix}_pc_short`,
  },
  jwt: {
    positive: `token: ${JWT}`,
    secret: JWT,
    kept: ['token: '],
    negative: `${JWT.split('.')[0]} alone, and eyJabc.def, and version.eyJpart`,
  },
  'authorization-header': {
    positive: `curl -H "Authorization: Basic ${fake('', 20, B64)}" https://api.example.com`,
    secret: fake('', 20, B64),
    kept: ['curl -H "Authorization: Basic ', '" https://api.example.com'],
    negative: 'The Authorization: Bearer header carries the token.',
  },
  'bearer-token': {
    positive: `Use Bearer ${fake('', 32)} for the call`,
    secret: fake('', 32),
    kept: ['Use Bearer ', ' for the call'],
    negative: 'The Bearer of bad news arrived.',
  },
  'generic-secret': {
    positive: `DB_PASSWORD=${['Xk9#mP2', '$vL5@nQ8!zR'].join('')}`,
    secret: ['Xk9#mP2', '$vL5@nQ8!zR'].join(''),
    kept: ['DB_PASSWORD='],
    negative: [
      'password = hunter2',
      'token: process.env.GITHUB_TOKEN_VALUE',
      'secret = getSecretFromVaultService()',
      'tokenizer=bert-base-uncased-whole-word',
      'api_key=YOUR_API_KEY_GOES_HERE_NOW',
      'password: ${DB_PASSWORD_FROM_ENVIRONMENT}',
    ].join('\n'),
  },
};

describe('SCRUB_RULES', () => {
  it('is frozen data with unique, well-formed names and global patterns', () => {
    expect(Object.isFrozen(SCRUB_RULES)).toBe(true);
    const names = SCRUB_RULES.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    for (const r of SCRUB_RULES) {
      expect(Object.isFrozen(r)).toBe(true);
      expect(r.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(r.pattern.flags).toContain('g');
      expect(r.description.length).toBeGreaterThan(10);
    }
  });

  it('has a positive and a near-miss case in this file for every rule', () => {
    expect(Object.keys(CASES).sort()).toEqual(SCRUB_RULES.map((r) => r.name).sort());
  });
});

describe('scrub: one rule at a time', () => {
  it.each(Object.entries(CASES))('%s redacts its positive case and keeps the context', (name, c) => {
    const { text, redactions } = scrub(c.positive);
    expect(redactions).toEqual([name]);
    expect(text).toContain(`[REDACTED:${name}]`);
    expect(text).not.toContain(c.secret);
    for (const k of c.kept) expect(text).toContain(k);
  });

  it.each(Object.entries(CASES))('%s leaves its near miss alone', (_name, c) => {
    expect(scrub(c.negative)).toEqual({ text: c.negative, redactions: [] });
  });
});

describe('scrub: more shapes', () => {
  it.each([
    ['an OpenSSH key', `${BEGIN(`OPENSSH ${PRIV}`)}\n${fake('b3Bl', 70, B64)}\n${END(`OPENSSH ${PRIV}`)}`, true],
    ['a PKCS#8 key', `${BEGIN(PRIV)}\n${fake('MIIE', 64, B64)}\n${END(PRIV)}`, true],
    [
      'an encrypted key with headers',
      `${BEGIN(`RSA ${PRIV}`)}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${fake('', 32, '0123456789ABCDEF')}\n\n${fake('', 64, B64)}\n${END(`RSA ${PRIV}`)}`,
      true,
    ],
    ['a PGP private key block', `${BEGIN(`PGP ${PRIV} BLOCK`)}\n\n${fake('lQOY', 64, B64)}\n=AbCd\n${END(`PGP ${PRIV} BLOCK`)}`, true],
    ['a key cut off before its END line', `${BEGIN(`EC ${PRIV}`)}\n${fake('MHcC', 64, B64)}\n${fake('', 30, B64)}`, false],
  ])('removes %s completely', (_label, pem, hasEnd) => {
    const { text, redactions } = scrub(`before\n${pem}\nafter`);
    expect(redactions).toEqual(['private-key']);
    // With no END line, everything that could still be key material goes too, "after" included.
    expect(text).toBe(hasEnd ? 'before\n[REDACTED:private-key]\nafter' : 'before\n[REDACTED:private-key]');
  });

  it.each([
    ['mongodb+srv', `mongodb+srv://app:${fake('', 12)}@cluster0.example.net/db`, 'mongodb+srv://[REDACTED:url-credentials]@cluster0.example.net/db'],
    ['redis with an empty user', `redis://:${fake('', 12)}@cache:6379`, 'redis://[REDACTED:url-credentials]@cache:6379'],
    ['amqp', 'amqp://guest:guest@rabbit:5672', 'amqp://[REDACTED:url-credentials]@rabbit:5672'],
    ['mysql', `mysql://root:${fake('', 10)}@localhost/db`, 'mysql://[REDACTED:url-credentials]@localhost/db'],
    ['https with a token as password', `https://x-access-token:${fake('ghs_', 36)}@github.com/o/r.git`, 'https://[REDACTED:url-credentials]@github.com/o/r.git'],
  ])('redacts credentials in a %s URL', (_label, input, expected) => {
    expect(scrub(input).text).toBe(expected);
  });

  it.each([
    ['a legacy OpenAI key', fake('sk-', 48), 'openai-key'],
    ['a fine-grained GitHub token', fake('github_pat_', 82, `${ALNUM}_`), 'github-token'],
    ['a Slack app token', `xapp-1-A0123456789-1234567890123-${fake('', 20)}`, 'slack-token'],
    ['a Stripe restricted key', fake('rk_live_', 30), 'stripe-key'],
    ['a temporary AWS key id', `ASIA${fake('', 16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')}`, 'aws-access-key-id'],
    ['an AWS secret in JSON', `"SecretAccessKey": "${AWS_SECRET}"`, 'aws-secret-access-key'],
    ['an AWS secret in an environment line', `AWS_SECRET_ACCESS_KEY=${AWS_SECRET}`, 'aws-secret-access-key'],
    ['a lowercase HTTP/2 authorization header', `authorization: bearer ${fake('', 24)}`, 'authorization-header'],
    ['a hex client secret', `client_secret = "${fake('', 24, '0123456789abcdef')}"`, 'generic-secret'],
    ['an OAuth access token in a query string', `?access_token=ya29.${fake('A0', 30)}&x=1`, 'generic-secret'],
    ['an API key with symbols', `"apiKey": "${fake('', 20, 'aZ9#xQ2!mK7@')}"`, 'generic-secret'],
  ])('redacts %s', (_label, input, rule) => {
    const { text, redactions } = scrub(input);
    expect(redactions).toEqual([rule]);
    expect(text).toContain(`[REDACTED:${rule}]`);
  });

  it('reports one redaction per hit, in rule order', () => {
    const input = `a ${fake('ghp_', 36)} b ${fake('ghp_', 40)} c ${JWT}`;
    expect(scrub(input).redactions).toEqual(['github-token', 'github-token', 'jwt']);
  });
});

describe('scrub: ordinary text survives', () => {
  const prose = [
    'Refactored the session store in packages/companion/src/store.ts and',
    'C:\\Users\\Sam\\Documents\\GitHub\\orchard-api\\repo\\packages\\core\\src\\scrub.ts.',
    'Commit e3b0c44298fc1c149afbf4c8996fb92427ae41e4 fixes the race; see https://github.com/acme/dashlamp/pull/12?tab=files#diff.',
    'The session id is 0f8fad5b-d9cb-469f-a165-70867728950e and the build took 12.5 s.',
    'TODO: rotate the api key next week; the password field is required, and token: string is the type.',
    'Use `const token = await getToken();` then pass the token to fetch().',
    'The risk-assessment-for-the-new-deployment-pipeline needs a task-force review.',
    'Email sam@example.com or call +1 555 0100. Version v1.2.3, color #a1b2c3, base64 aGVsbG8gd29ybGQ=.',
    'Docs: postgres://localhost:5432/app and ssh git@github.com:org/repo.git',
    'Secrets Manager stores them; the Bearer of bad news is the CI bot. Is that OK?',
  ].join('\n');

  const code = [
    'const config = {',
    '  password: process.env.DB_PASSWORD,',
    "  apiKey: getSecret('stripe'),",
    '  token: undefined,',
    '  secretAccessKey: credentials.secretAccessKey,',
    '};',
    'if (user?.token) headers.Authorization = `Bearer ${user.token}`;',
    'export type Token = { token: string; expires_at: number };',
    'git checkout 3f786850e387550fdab836ed7e6dc881de23001b',
  ].join('\n');

  it('leaves prose, paths, hashes, UUIDs and URLs untouched', () => {
    expect(scrub(prose)).toEqual({ text: prose, redactions: [] });
  });

  it('leaves ordinary code that merely mentions secrets untouched', () => {
    expect(scrub(code)).toEqual({ text: code, redactions: [] });
  });
});

describe('scrub: idempotence', () => {
  it.each(Object.entries(CASES))('scrubbing the %s output again changes nothing', (_name, c) => {
    const once = scrub(c.positive);
    expect(scrub(once.text)).toEqual({ text: once.text, redactions: [] });
  });

  it('holds for a document full of mixed secrets', () => {
    const doc = Object.values(CASES)
      .map((c) => `${c.positive}\n${c.negative}`)
      .join('\n\n');
    const once = scrub(doc);
    expect(once.redactions.length).toBeGreaterThanOrEqual(Object.keys(CASES).length);
    expect(scrub(once.text)).toEqual({ text: once.text, redactions: [] });
  });
});

describe('scrub: adversarial performance', () => {
  const N = 200_000;
  const repeat = (s: string) => s.repeat(Math.ceil(N / s.length)).slice(0, N);
  const randomMix = (() => {
    const rand = seededRandom(42);
    const alphabet = 'aZ09_-.:/@=+ \n"\'eyJskAIzaKIghpxob[]`';
    let s = '';
    for (let i = 0; i < N; i++) s += alphabet.charAt(Math.floor(rand() * alphabet.length));
    return s;
  })();

  const inputs: Array<[string, string]> = [
    ['one long word', 'a'.repeat(N)],
    ['repeated sk-ant-', repeat('sk-ant-')],
    ['repeated sk-', repeat('sk-')],
    ['repeated sk-proj-', repeat('sk-proj-')],
    ['repeated eyJ-', repeat('eyJ-')],
    ['repeated eyJa.', repeat('eyJa.')],
    ['JWT-like chain', repeat('eyJaaaaa.eyJaaaaa')],
    ['repeated scheme and colon', repeat('a://:')],
    ['a password with no host', `postgres://u:${'p'.repeat(N)}`],
    ['a user with no password', `x://${'a'.repeat(N)}`],
    ['schemes inside a word', repeat('a.b+c-')],
    ['repeated PEM headers', repeat(`-----BEGIN ${PRIV}-----`)],
    ['a PEM header followed by spaces', `-----BEGIN${' '.repeat(N)}`],
    ['a PEM body with no end', `${BEGIN(PRIV)}${'A'.repeat(N)}`],
    ['a PEM body of dashes', `${BEGIN(PRIV)}${repeat('-A')}`],
    ['a keyword followed by spaces', `password${' '.repeat(N)}`],
    ['repeated assignments', repeat('password=')],
    ['repeated keywords', repeat('token')],
    ['keyword with a long name tail', repeat('secret_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')],
    ['repeated AWS secret names', repeat('secret_access_key="')],
    ['repeated authorization headers', repeat('Authorization: Bearer ')],
    ['repeated Bearer', repeat('Bearer ')],
    ['repeated AIza', repeat('AIza')],
    ['repeated AKIA', repeat('AKIA')],
    ['repeated ghp_', repeat('ghp_')],
    ['repeated xoxb-', repeat('xoxb-')],
    ['random mix of risky characters', randomMix],
  ];

  it.each(inputs)('handles 200 KB of %s quickly', (_label, input) => {
    expect(input.length).toBeGreaterThanOrEqual(N);
    const start = performance.now();
    scrub(input);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
