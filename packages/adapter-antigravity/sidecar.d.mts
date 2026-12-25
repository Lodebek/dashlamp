export declare const MARKER: string;
export declare const BEAT_MS: number;
export declare const TICK_MS: number;
export declare const SEND_TIMEOUT_MS: number;
export declare const ABANDONED_MS: number;
export declare const EXPIRE_MS: number;
export declare const FAILING_MS: number;
export declare function stateDir(env?: NodeJS.ProcessEnv): string;
export declare function parseShim(text: string): { file: string; args: string[] } | null;
export declare function findAgentapi(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): { file: string; args: string[] } | null;
export declare function createSidecar(opts?: { env?: NodeJS.ProcessEnv; clock?: () => number; timeoutMs?: number; log?: (code: string) => void }): {
  tick(): Promise<void>;
  beat(): void;
};
