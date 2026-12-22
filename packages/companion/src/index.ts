export { Daemon, normalizeFingerprint, type DaemonOptions, type CommandResponse, type SyncOutcome } from './daemon.js';
export { runCli, type CliIO } from './commands.js';
export { sendCommand, NotRunningError } from './client.js';
export { pair, type PairOptions, type PairResult } from './pair.js';
export { doctor, type Check } from './doctor.js';
export { CloudClient, CloudError, type FetchLike } from './cloud.js';
export { PollingReplyChannel, type ReplyChannel, type ReplySink } from './channel.js';
export {
  DEFAULT_CONFIG,
  loadConfig,
  saveConfig,
  updateConfig,
  checkServerUrl,
  type CompanionConfig,
  type StopStrategy,
} from './config.js';
export { stateDir, pipePath, ensurePipePath, readPipeName, statePath, FILES } from './paths.js';
export { loadCredentials, saveCredentials, TrustStore, ReplayCache, type Credentials, type TrustedPhone } from './stores.js';
