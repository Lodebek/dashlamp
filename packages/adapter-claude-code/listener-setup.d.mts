export declare const LISTENER_TIMEOUT_SECONDS: number;
export declare function listenerSourceDir(): string;
export interface PreparedListener {
  kind: 'exe' | 'sh' | 'node';
  command: string;
  /** Ends with the home folder. */
  args: string[];
  /** Why a lighter listener was not used; null when the preferred one is in use. */
  reason: string | null;
}
export declare function prepareListener(opts: {
  home: string;
  sourceDir?: string;
  platform?: string;
  node?: string;
  env?: Record<string, string | undefined>;
  prefer?: 'exe' | 'sh' | 'node';
}): PreparedListener;
export declare function writeListenerInfo(home: string, info: PreparedListener): void;
export declare function readListenerInfo(home: string): { kind: string; reason: string | null; command: string; at: number } | null;
