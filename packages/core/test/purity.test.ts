/**
 * Guards the package's promise: zero runtime dependencies and nothing Node-specific in src, so the
 * same code runs in browsers (Safari on iOS included) and Node 22+.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as core from '../src/index.js';

const srcDir = new URL('../src/', import.meta.url);
const sources = readdirSync(srcDir)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => [f, readFileSync(new URL(f, srcDir), 'utf8')] as const);

/** The source with comment-only lines removed, so documentation may mention process.env and the like. */
function codeOnly(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line))
    .join('\n');
}

describe('package purity', () => {
  it('has no runtime dependencies', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    expect(pkg['dependencies']).toBeUndefined();
    expect(pkg['peerDependencies']).toBeUndefined();
    expect(Object.keys(pkg['devDependencies'] as object).sort()).toEqual(['typescript', 'vitest']);
  });

  it.each(sources)('%s uses no Node built-ins, Buffer, process or require', (_file, source) => {
    const text = codeOnly(source);
    expect(text).not.toMatch(/from\s+['"]node:/);
    expect(text).not.toMatch(/\brequire\s*\(/);
    expect(text).not.toMatch(/\bBuffer\b/);
    expect(text).not.toMatch(/\bprocess\./);
  });

  it.each(sources)('%s imports only relative .js paths', (_file, text) => {
    for (const m of text.matchAll(/^(?:import|export)\b[^;]*?from\s+['"]([^'"]+)['"]/gm)) {
      expect(m[1]).toMatch(/^\.\/[a-z]+\.js$/);
    }
  });

  it('uses no regex lookbehind in src, which older Safari cannot parse', () => {
    for (const [, text] of sources) expect(text).not.toMatch(/\(\?<[=!]/);
  });

  it('exports the documented API', () => {
    expect(Object.keys(core).sort()).toEqual(
      [
        'ASK_REFUSALS',
        'LOCK_PURPOSE',
        'LOCK_OFF_PURPOSE',
        'LOCK_ENROLL_PURPOSE',
        'UNLOCK_PURPOSE',
        'RISKY_ALLOW_PURPOSE',
        'ACTION_CHECK_PURPOSE',
        'UNLOCK_MAX_SECONDS',
        'LOCK_IDLE_CHOICES',
        'LOCK_IDLE_DEFAULT',
        'PASSKEY_ALGS',
        'parseAssertion',
        'parseUnlockProof',
        'parseSignedLock',
        'parseSignedLockOff',
        'parseLockNotice',
        'parseDeviceProof',
        'enrollChallenge',
        'unlockChallenge',
        'riskyAllowChallenge',
        'actionChallenge',
        'lockOffChallenge',
        'derToRaw',
        'verifyAssertion',
        'verifyRegistration',
        'applyLockNotice',
        'checkDeviceProof',
        'RISK_REASONS',
        'riskyCommand',
        'riskyTool',
        'CAPS',
        'END_LIFETIME_SECONDS',
        'END_PURPOSE',
        'SHOW_CODE_EVERY_SECONDS',
        'SHOW_CODE_LIFETIME_SECONDS',
        'SHOW_CODE_PURPOSE',
        'askEnvelope',
        'askKind',
        'signEnd',
        'signShowCode',
        'validateEndShape',
        'validateShowCodeShape',
        'verifyEnd',
        'verifyShowCode',
        'DROP_CHUNK_PURPOSE',
        'DROP_FOLDER',
        'DROP_LIFETIME_SECONDS',
        'DROP_MAX_FILE_BYTES',
        'DROP_MAX_FILES',
        'DROP_MAX_TOTAL_BYTES',
        'DROP_MESSAGE_PURPOSE',
        'DROP_NAME_CHARS',
        'DROP_NOTE_CHARS',
        'DROP_PURPOSE',
        'DROP_REFUSALS',
        'DROP_UNREACHABLE_AFTER_SECONDS',
        'dropChunkContext',
        'dropLimitProblem',
        'dropMessageContext',
        'dropPartBytes',
        'filesAddedText',
        'MAX_DROP_REQUESTS_PER_SYNC',
        'okDropName',
        'signFileDrop',
        'sizeWords',
        'validateDropShape',
        'verifyFileDrop',
        'parsePcKeys',
        'PC_KEYS_PURPOSE',
        'PC_SIGNED_PURPOSE',
        'pcKeyCode',
        'pcSignedText',
        'START_TEXT_PURPOSE',
        'startTextContext',
        'START_SEALED_MAX_CT_CHARS',
        'CONVERSATION_PAGE_CHARS',
        'CONVERSATION_PAGE_KEEP_SECONDS',
        'CONVERSATION_PURPOSE',
        'CONVERSATION_REQUEST_SECONDS',
        'CONVERSATION_TURN_CHARS',
        'ConversationReader',
        'DEFAULT_SYNC_BUDGET_TOKENS',
        'MAX_ANSWERS',
        'MAX_ANSWER_KEY_CHARS',
        'MAX_ANSWER_VALUE_CHARS',
        'MAX_CLOCK_SKEW_SECONDS',
        'MAX_CONVERSATION_PAGES_PER_SESSION',
        'MAX_CONVERSATION_REQUESTS_PER_SYNC',
        'LONG_TURN_SECONDS',
        'MAX_ENABLED_RULES_PER_SCOPE',
        'MAX_READ_MARKS_PER_SYNC',
        'MAX_REPLY_LIFETIME_SECONDS',
        'MAX_REPLY_TEXT_CHARS',
        'MAX_SEALED_CT_CHARS',
        'MAX_SEAL_RECIPIENTS',
        'MIN_PEPPER_CHARS',
        'NOTIFY_PURPOSE',
        'NO_REPLY_REASONS',
        'NOTIFY_STATEMENT_MAX_SKEW_SECONDS',
        'PAIRING_ALPHABET',
        'PAIRING_CODE_LENGTH',
        'PRODUCT',
        'READING_KEY_PURPOSE',
        'READ_MARK_MAX_AGE_SECONDS',
        'READ_MARK_MAX_PER_MINUTE',
        'SCRUB_RULES',
        'SEAL_VERSION',
        'WAIT_DIGEST_RE',
        'allowedActions',
        'asksSomething',
        'base64url',
        'canonicalJson',
        'capText',
        'checkToken',
        'collapseEvents',
        'conversationContext',
        'conversationPage',
        'estimateTokens',
        'exportPublicJwk',
        'exportReadingJwk',
        'fingerprint',
        'formatPairingCode',
        'formatSyncBlock',
        'generatePairingCode',
        'generatePollSecret',
        'generateReadingKeyPair',
        'generateSigningKeyPair',
        'hashToken',
        'importPublicJwk',
        'isConversationPage',
        'isUuid',
        'mintToken',
        'normalizePairingCode',
        'notifyRegistrationText',
        'openSealed',
        'parsePublicJwk',
        'payloadProblem',
        'projectSlugFromPath',
        'randomBytes',
        'readingKeyStatementText',
        'replyTextForAgent',
        'sanitizeLine',
        'sanitizeText',
        'scrub',
        'sealFor',
        'sha256Hex',
        'signCanonical',
        'signEnvelope',
        'toHex',
        'utf8',
        'uuid',
        'validateEnvelopeShape',
        'validateSealedShape',
        'validateSessionSnapshot',
        'validateWaitSnapshot',
        'verifyCanonical',
        'verifyReply',
        'verifySignature',
        'waitDigest',
        'FOLDER_LABEL_CHARS',
        'FOLDER_LIST_PURPOSE',
        'MAX_OFFERED_FOLDERS',
        'MAX_OPEN_STARTED',
        'MAX_STARTS_PER_HOUR',
        'START_FRAME_RE',
        'START_LIFETIME_SECONDS',
        'START_MAX_CHARS',
        'START_PURPOSE',
        'START_REFUSALS',
        'folderListContext',
        'isFolderList',
        'plainName',
        'signStart',
        'startFrameLine',
        'startTextForAgent',
        'validateStartShape',
        'verifyStart',
        'detectMadeType',
        'FILE_CHUNK_BYTES',
        'FILE_CHUNK_PURPOSE',
        'FILE_KEEP_SECONDS',
        'FILE_REQUEST_SECONDS',
        'fileChunkContext',
        'filePartLength',
        'filePartsOf',
        'isMadeList',
        'MADE_LIST_PURPOSE',
        'MADE_MAX_FILE_BYTES',
        'MADE_MAX_LISTED',
        'MADE_MAX_OPENABLE_PER_TURN',
        'MADE_MIME',
        'MADE_NAME_CHARS',
        'MADE_SNIFF_BYTES',
        'madeListContext',
        'MAX_FILE_PARTS',
        'MAX_FILE_REQUESTS_PER_SYNC',
        'MAX_FILE_UPLOAD_BODY_BYTES',
        'MAX_WAITING_FILE_BYTES',
        'TOO_MUCH_WAITING',
        'openSealedBytes',
        'sealBytesFor',
        'MAX_SEALED_CHUNK_CT_CHARS',
        'validateSealedChunkShape',
      ].sort(),
    );
  });
});
