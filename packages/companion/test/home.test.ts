import { describe, expect, it } from 'vitest';
import { cleanWait, homePattern, shortenHome } from '../src/core.js';
import { homedir } from 'node:os';

describe('home folder is not uploaded', () => {
  const win = homePattern('C:\\Users\\sam', true);
  const nix = homePattern('/home/sam', false);

  it('replaces every way a Windows path is written', () => {
    expect(shortenHome('C:\\Users\\sam\\proj\\a.txt', win)).toBe('~\\proj\\a.txt');
    expect(shortenHome('C:/Users/sam/proj/a.txt', win)).toBe('~/proj/a.txt');
    expect(shortenHome('c:/users/SAM/proj', win)).toBe('~/proj');
    // As it appears inside JSON text, with doubled backslashes.
    expect(shortenHome('"C:\\\\Users\\\\sam\\\\proj"', win)).toBe('"~\\\\proj"');
    expect(shortenHome('cd C:/Users/sam && ls C:/Users/sam/x', win)).toBe('cd ~ && ls ~/x');
  });

  it('replaces the Git Bash and WSL forms of a Windows path', () => {
    expect(shortenHome('printf x > "/c/Users/sam/proj/a.txt"', win)).toBe('printf x > "~/proj/a.txt"');
    expect(shortenHome('/mnt/c/Users/sam/proj', win)).toBe('~/proj');
    expect(shortenHome('/d/Users/sam/proj', win)).toBe('/d/Users/sam/proj');
  });

  it('replaces a POSIX home and respects case there', () => {
    expect(shortenHome('/home/sam/proj', nix)).toBe('~/proj');
    expect(shortenHome('/HOME/SAM/proj', nix)).toBe('/HOME/SAM/proj');
  });

  it('does not match inside a longer name', () => {
    expect(shortenHome('C:/Users/samantha/proj', win)).toBe('C:/Users/samantha/proj');
    expect(shortenHome('/home/sam-old/proj', nix)).toBe('/home/sam-old/proj');
  });

  it('refuses a home folder too short to replace safely', () => {
    expect(homePattern('/', false)).toBeNull();
    expect(homePattern('C:\\', true)).toBeNull();
    expect(homePattern('', false)).toBeNull();
  });

  it('is applied to a wait before it is uploaded', () => {
    const home = homedir().replace(/\\/g, '/');
    const w = cleanWait({
      wait_event_id: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e01',
      session_id: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e02',
      kind: 'permission',
      answerable: true,
      assistant_excerpt: `printf hi > "${home}/proj/a.txt"`,
      detail: { tool: 'Bash', summary: `Bash: write ${home}/proj/a.txt` },
      redactions: [],
      incomplete: false,
      opened_at: 1797680000,
    });
    expect(w).not.toBeNull();
    expect(JSON.stringify(w)).not.toContain(home);
    expect(w!.assistant_excerpt).toBe('printf hi > "~/proj/a.txt"');
  });
});
