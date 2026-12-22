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
