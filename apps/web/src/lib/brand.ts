import { PRODUCT } from './core';

/**
 * Every user-visible name in the web app comes from here. The product name itself comes from
 * PRODUCT in packages/core, so renaming the product is a one-line change there.
 */
export const BRAND = {
  name: PRODUCT.name,
  /** The command people type on their PC, e.g. `dashlamp pair`. */
  cli: PRODUCT.slug,
  /** Installs the companion and the agent hooks. Prefer `setupCommandFor`, which names this site. */
  setupCommand: `npx ${PRODUCT.slug} setup`,
  /** Key used for this app's own browser storage (theme choice, drafts). */
  storagePrefix: PRODUCT.slug,
  tagline: 'Control your agentic IDEs from anywhere.',
  description:
    'Turn your phone, laptop, or any browser into a live terminal to the AI agents running in Visual Studio Code and Antigravity on your own computers.',
  maker: { name: 'Lodebek', url: 'https://lodebek.com' },
  /** Public repository. Set when it exists; links to it are hidden while this is null. */
  repoUrl: 'https://github.com/Lodebek/dashlamp' as string | null,
} as const;

/** Human names for the agent tools a session can come from. */
export const ADAPTER_LABEL: Record<string, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  codex: 'Codex',
  cursor: 'Cursor',
  copilot: 'Copilot',
  browser: 'Browser chat',
  /** Only the public demo (components/demo), which names no other company's product. */
  demo: 'AI coding session',
};

export const PLATFORM_LABEL: Record<string, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  other: 'Other system',
};

/**
 * The one line to run on the PC. It names this site, because the program has no built-in address:
 * each DashLamp site is someone's own.
 */
export function setupCommandFor(origin: string): string {
  return `${BRAND.setupCommand} --server ${origin || 'https://your-dashlamp-site'}`;
}
