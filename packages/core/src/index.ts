/**
 * @dashlamp/core: shared contract types and security primitives. Zero runtime dependencies,
 * WebCrypto only, no Node built-ins, so it runs unchanged in browsers (Safari on iOS included)
 * and in Node 22+.
 */

export * from './types.js';

export { base64url, isUuid, randomBytes, sha256Hex, toHex, utf8, uuid } from './encoding.js';
export { canonicalJson } from './canonical.js';
export { capText, estimateTokens, sanitizeLine, sanitizeText } from './text.js';
export { exportPublicJwk, fingerprint, generateSigningKeyPair, importPublicJwk, parsePublicJwk } from './keys.js';
export { allowedActions, payloadProblem, validateEnvelopeShape } from './envelope.js';
export { signCanonical, signEnvelope, verifyCanonical, verifySignature } from './signing.js';
export { NOTIFY_PURPOSE, NOTIFY_STATEMENT_MAX_SKEW_SECONDS, notifyRegistrationText, type NotifyRegistration } from './notify.js';
export { replyTextForAgent, verifyReply, type OpenWait, type TrustedDevice, type VerifyContext } from './verify.js';
export { WAIT_DIGEST_RE, waitDigest } from './digest.js';
export { checkToken, hashToken, MIN_PEPPER_CHARS, mintToken, type MintedToken, type MintTokenOptions } from './tokens.js';
export {
  formatPairingCode,
  generatePairingCode,
  generatePollSecret,
  normalizePairingCode,
  PAIRING_ALPHABET,
  PAIRING_CODE_LENGTH,
} from './pairing.js';
export { SCRUB_RULES, scrub, type ScrubResult, type ScrubRule } from './scrub.js';
export {
  collapseEvents,
  DEFAULT_SYNC_BUDGET_TOKENS,
  formatSyncBlock,
  type SyncBlockInput,
  type SyncBlockResult,
} from './sync.js';
export { asksSomething, projectSlugFromPath, validateSessionSnapshot, validateWaitSnapshot } from './status.js';
export {
  exportReadingJwk,
  generateReadingKeyPair,
  MAX_SEAL_RECIPIENTS,
  MAX_SEALED_CT_CHARS,
  openSealed,
  openSealedBytes,
  sealBytesFor,
  MAX_SEALED_CHUNK_CT_CHARS,
  validateSealedChunkShape,
  READING_KEY_PURPOSE,
  readingKeyStatementText,
  SEAL_VERSION,
  sealFor,
  validateSealedShape,
  type ReadingKeyStatement,
  type Sealed,
  type SealRecipient,
} from './seal.js';
export {
  CONVERSATION_PAGE_CHARS,
  CONVERSATION_PURPOSE,
  CONVERSATION_TURN_CHARS,
  conversationContext,
  conversationPage,
  ConversationReader,
  isConversationPage,
  type ConversationPage,
  type ConversationTurn,
} from './conversation.js';
export {
  detectMadeType,
  FILE_CHUNK_BYTES,
  FILE_CHUNK_PURPOSE,
  FILE_KEEP_SECONDS,
  FILE_REQUEST_SECONDS,
  fileChunkContext,
  filePartLength,
  filePartsOf,
  isMadeList,
  MADE_LIST_PURPOSE,
  MADE_MAX_FILE_BYTES,
  MADE_MAX_LISTED,
  MADE_MAX_OPENABLE_PER_TURN,
  MADE_MIME,
  MADE_NAME_CHARS,
  MADE_SNIFF_BYTES,
  madeListContext,
  MAX_FILE_PARTS,
  MAX_FILE_REQUESTS_PER_SYNC,
  MAX_FILE_UPLOAD_BODY_BYTES,
  MAX_WAITING_FILE_BYTES,
  TOO_MUCH_WAITING,
  type FileRequest,
  type MadeFile,
  type MadeList,
  type MadeType,
} from './made.js';
export { parsePcKeys, PC_KEYS_PURPOSE, PC_SIGNED_PURPOSE, pcKeyCode, pcSignedText, START_TEXT_PURPOSE, startTextContext, type PcPublicKeys } from './pckeys.js';
export {
  DROP_CHUNK_PURPOSE,
  DROP_FOLDER,
  DROP_LIFETIME_SECONDS,
  DROP_MAX_FILE_BYTES,
  DROP_MAX_FILES,
  DROP_MAX_TOTAL_BYTES,
  DROP_MESSAGE_PURPOSE,
  DROP_NAME_CHARS,
  DROP_NOTE_CHARS,
  DROP_PURPOSE,
  DROP_REFUSALS,
  DROP_UNREACHABLE_AFTER_SECONDS,
  dropChunkContext,
  dropLimitProblem,
  dropMessageContext,
  dropPartBytes,
  filesAddedText,
  MAX_DROP_REQUESTS_PER_SYNC,
  okDropName,
  signFileDrop,
  sizeWords,
  validateDropShape,
  verifyFileDrop,
  type DropFileEntry,
  type DropLimit,
  type DropRefusal,
  type DropRequest,
  type FileDrop,
  type SignedFileDrop,
  type VerifyDropContext,
  type VerifyDropResult,
} from './drop.js';
export {
  FOLDER_LABEL_CHARS,
  FOLDER_LIST_PURPOSE,
  folderListContext,
  isFolderList,
  MAX_OFFERED_FOLDERS,
  MAX_OPEN_STARTED,
  MAX_STARTS_PER_HOUR,
  plainName,
  signStart,
  START_FRAME_RE,
  START_LIFETIME_SECONDS,
  START_MAX_CHARS,
  START_PURPOSE,
  START_REFUSALS,
  START_SEALED_MAX_CT_CHARS,
  startFrameLine,
  startTextForAgent,
  validateStartShape,
  verifyStart,
  type FolderList,
  type OfferedFolderEntry,
  type SignedStart,
  type StartAck,
  type StartEnvelope,
  type StartRefusal,
  type VerifyStartContext,
  type VerifyStartResult,
} from './start.js';
export * from './ask.js';
export * from './unlock.js';
export * from './risk.js';
