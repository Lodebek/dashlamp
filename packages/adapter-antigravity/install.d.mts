export declare const ENTRY_NAME: string;
export declare const MARKER: string;
export declare const TIMEOUTS: Readonly<{ SessionStart: number; Stop: number }>;
export declare const EVENTS: readonly ('SessionStart' | 'Stop')[];
export declare const WRAPPER_NAME_RE: RegExp;

export declare class HooksFileError extends Error {
  code: 'MALFORMED' | 'UNREADABLE' | 'UNSAFE_PATH' | 'NO_HOOK' | 'NOT_OURS' | 'BAD_EVENT';
}

export declare function hookScriptPath(): string;
export declare function defaultHooksPath(): string;
export declare function q(s: string): string;
export declare function fileTag(hooksFile: string): string;
export declare function wrapperPath(hookPath: string, hooksFile: string, event: string): string;
export declare function storedCommand(wrapper: string): string;
export declare function wrapperText(opts: { node: string; hookName: string; event: string }): string;
export declare function buildWrappers(opts?: { hooksFile?: string; hookPath?: string; node?: string }): {
  event: 'SessionStart' | 'Stop';
  path: string;
  command: string;
  text: string;
}[];
export declare function buildEntry(opts?: { hooksFile?: string; hookPath?: string; node?: string; platform?: string }): Record<string, unknown>;
export declare function installHooks(opts?: { hooksFile?: string; hookPath?: string; node?: string; now?: Date }): {
  hooksFile: string;
  changed: boolean;
  backupPath: string | null;
  /** Windows: the wrapper files the entry names. Empty elsewhere. */
  wrappers: string[];
};
export declare function uninstallHooks(opts?: { hooksFile?: string; now?: Date }): {
  hooksFile: string;
  changed: boolean;
  backupPath: string | null;
  removedWrappers: string[];
};
export declare function hooksStatus(opts?: { hooksFile?: string }): { hooksFile: string; installed: boolean };

export declare const SIDECAR_ID: string;
export declare const SIDECAR_MARKER: string;
export declare function sidecarScriptPath(): string;
export declare function sidecarPaths(hooksFile?: string): { sidecarFile: string; configFile: string };
export declare function buildSidecar(opts?: { sidecarPath?: string; node?: string; stateHome?: string }): Record<string, unknown>;
export declare function installSidecar(opts?: { hooksFile?: string; sidecarPath?: string; node?: string; stateHome?: string; now?: Date }): {
  sidecarFile: string;
  configFile: string;
  changed: boolean;
  enabled: boolean;
  backupPath: string | null;
};
export declare function uninstallSidecar(opts?: { hooksFile?: string; now?: Date }): {
  sidecarFile: string;
  configFile: string;
  changed: boolean;
  backupPath: string | null;
};
export declare function sidecarStatus(opts?: { hooksFile?: string }): { sidecarFile: string; configFile: string; installed: boolean; enabled: boolean };
