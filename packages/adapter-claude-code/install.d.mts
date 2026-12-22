export declare const MARKER: string;
export declare const STRATEGIES: readonly ['rewake', 'block-when-away', 'block-always'];
export declare const TIMEOUTS: Readonly<Record<string, number>>;

export type StopStrategy = 'rewake' | 'block-when-away' | 'block-always';

export declare class SettingsError extends Error {
  code: 'MALFORMED' | 'UNREADABLE' | 'BAD_STRATEGY';
}

export interface InstallOptions {
  settingsFile?: string;
  strategy?: StopStrategy;
  hookPath?: string;
  node?: string;
  form?: 'exec' | 'shell';
  now?: Date;
  /** The standing listener to register (from prepareListener); only with the rewake strategy. */
  listener?: { command: string; args: string[] };
}

export declare function hookScriptPath(): string;
export declare function defaultSettingsPath(): string;
export declare function buildEntries(opts?: InstallOptions): Record<string, unknown[]>;
export declare function isOurs(handler: unknown): boolean;
export declare function installHooks(opts?: InstallOptions): {
  settingsFile: string;
  changed: boolean;
  backupPath: string | null;
  events: string[];
};
export declare function uninstallHooks(opts?: { settingsFile?: string; now?: Date }): {
  settingsFile: string;
  changed: boolean;
  removed: number;
  backupPath: string | null;
};
export declare function hooksStatus(opts?: { settingsFile?: string }): {
  settingsFile: string;
  installed: boolean;
  events: string[];
  stopMode: 'block' | 'rewake' | null;
  /** A standing listener is registered. */
  listener: boolean;
  /** The old one-hour Stop wait is still registered. */
  oneHourWait: boolean;
};
export declare function isListener(handler: unknown): boolean;
