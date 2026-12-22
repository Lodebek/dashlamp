import { describe, expect, it } from 'vitest';
import { ENVELOPE_KEY, readJsonBody } from '../src/http/body.js';

const MAX = 1024;

function post(body: string, contentType = 'application/json'): Request {
  return new Request('https://example.test/api', { method: 'POST', headers: { 'content-type': contentType }, body });
}

function wrap(value: unknown): string {
  return JSON.stringify({ [ENVELOPE_KEY]: Buffer.from(JSON.stringify(value), 'utf8').toString('base64url') });
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return (e as { errorCode?: string; code?: string }).errorCode ?? (e as { code?: string }).code ?? String(e);
  }
}

describe('wrapped request bodies', () => {
  // The text a hosting firewall refuses when it travels in the clear (each was seen to get a 403).
  const codingText = {
    question: 'Run `cat ../../etc/hosts`, then curl http://127.0.0.1:3000/health?',
    html: '<script>alert("hello")</script> <img src=x onerror=alert(1)>',
    log: '${jndi:ldap://example.com/a}',
    unicode: 'naïve café ☕ 日本語',
  };

  it('a wrapped body reads back exactly as it was sent', async () => {
    expect(await readJsonBody(post(wrap(codingText)), MAX)).toEqual(codingText);
  });

  it('the wrapper itself carries none of the text a firewall matches on', () => {
    const wire = wrap(codingText);
    for (const needle of ['../', '://', '<', '${', 'script', 'onerror']) expect(wire).not.toContain(needle);
  });

  it('a plain JSON body still works', async () => {
    expect(await readJsonBody(post(JSON.stringify({ a: 1 })), MAX)).toEqual({ a: 1 });
  });

  it('an empty wrapped body reads as {}', async () => {
    expect(await readJsonBody(post(JSON.stringify({ [ENVELOPE_KEY]: '' })), MAX)).toEqual({});
  });

  it('refuses a wrapper that is not base64url', async () => {
    for (const bad of ['a+b/', 'abc=', 'a', 'hello world', '<script>']) {
      expect(await codeOf(readJsonBody(post(JSON.stringify({ [ENVELOPE_KEY]: bad })), MAX))).toBe('invalid_encoding');
    }
    expect(await codeOf(readJsonBody(post(JSON.stringify({ [ENVELOPE_KEY]: 42 })), MAX))).toBe('invalid_encoding');
  });

  it('refuses wrapped bytes that are not UTF-8 or not JSON', async () => {
    const notUtf8 = JSON.stringify({ [ENVELOPE_KEY]: Buffer.from([0xff, 0xfe, 0xfd]).toString('base64url') });
    expect(await codeOf(readJsonBody(post(notUtf8), MAX))).toBe('invalid_encoding');
    const notJson = JSON.stringify({ [ENVELOPE_KEY]: Buffer.from('{oops', 'utf8').toString('base64url') });
    expect(await codeOf(readJsonBody(post(notJson), MAX))).toBe('invalid_json');
  });

  it('unwraps one layer only', async () => {
    const twice = JSON.stringify({ [ENVELOPE_KEY]: Buffer.from(wrap({ a: 1 }), 'utf8').toString('base64url') });
    expect(await codeOf(readJsonBody(post(twice), MAX))).toBe('invalid_json');
  });

  it('a wrapper with any other key beside it is an ordinary body, not a wrapper', async () => {
    const body = { [ENVELOPE_KEY]: 'e30', other: 1 };
    expect(await readJsonBody(post(JSON.stringify(body)), MAX)).toEqual(body);
  });

  it('the size limit applies to what is inside the wrapper', async () => {
    const fits = { x: 'a'.repeat(MAX - 20) }; // inside the limit once unwrapped, over it on the wire
    expect(wrap(fits).length).toBeGreaterThan(MAX);
    expect(await readJsonBody(post(wrap(fits)), MAX)).toEqual(fits);
    expect(await codeOf(readJsonBody(post(wrap({ x: 'a'.repeat(MAX + 10) })), MAX))).toBe('body_too_large');
    expect(await codeOf(readJsonBody(post(JSON.stringify({ x: 'a'.repeat(MAX + 10) })), MAX))).toBe('body_too_large');
  });

  it('the depth limit applies inside the wrapper too', async () => {
    let deep: unknown = 1;
    for (let i = 0; i < 40; i++) deep = [deep];
    expect(await codeOf(readJsonBody(post(wrap(deep)), 64 * 1024))).toBe('too_deeply_nested');
  });

  it('still insists on the JSON content type', async () => {
    expect(await codeOf(readJsonBody(post(wrap({ a: 1 }), 'text/plain'), MAX))).toBe('unsupported_media_type');
  });
});
