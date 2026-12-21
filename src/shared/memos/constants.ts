import { NOTE_LOCK_ENVELOPE_PREFIX } from '../crypto'
import { LIMITS } from '../constants'
import type { MemoDisplayPreferences, MemoPreferences, MemoVisibility } from './types'

export const MEMOS_APP_PATH = '/memos'
export const MEMOS_API_PREFIX = '/api/memos'

export const MEMO_PAGE_SIZE = 16
export const MEMO_MAX_PAGE_SIZE = 50
export const MEMO_COMMENT_PAGE_SIZE = 16
export const MEMO_PUBLIC_PAGE_SIZE = 16

export const MEMO_DEFAULT_VISIBILITY: MemoVisibility = 'private'
export const MEMO_DEFAULT_REACTIONS = ['👍', '👎', '❤️', '🎉', '😄', '😕', '😢', '😡'] as const

export const MEMO_TAG_SEPARATOR = '/'
export const MEMO_TAGS_MAX = 64
export const MEMO_TAG_NAME_MAX_LENGTH = LIMITS.tagNameMaxLength

// D1 caps a row at 2 MB; plaintext and its search copy must fit with metadata.
export const MEMO_CONTENT_MAX_BYTES = 900_000
/**
 * The plaintext ceiling for a memo that is going to be sealed. AES-GCM ciphertext plus its base64
 * envelope is about 1.4x the plaintext, and a D1 row is capped at 2 MB; keeping the encrypted form
 * well under that leaves room for tags, timestamps and the rest of the row.
 */
export const MEMO_ENCRYPTED_CONTENT_MAX_BYTES = 400_000
/** The ceiling on a stored sealed value, including the version prefix, salt and nonce. */
export const MEMO_CIPHER_MAX_BYTES = 600_000
/** `<prefix><salt>:<nonce>:<ciphertext>` — the shared sealed-text prefix, so both features match. */
export const MEMO_CIPHER_PREFIX = NOTE_LOCK_ENVELOPE_PREFIX

export const MEMO_ATTACHMENT_SCOPES = ['all', 'media', 'audio', 'documents', 'unused'] as const
export type MemoAttachmentScope = (typeof MEMO_ATTACHMENT_SCOPES)[number]

export const MEMO_ATTACHMENT_MAX_BYTES = LIMITS.attachmentMaxBytes
export const MEMO_ATTACHMENT_UPLOADS_PER_HOUR = LIMITS.attachmentUploadsPerHour

export const MEMO_FILTER_MAX_BYTES = 8 * 1024
export const MEMO_FILTER_MAX_DEPTH = 32
export const MEMO_FILTER_REGEX_MAX_LENGTH = 256

export const MEMO_DRAFT_VERSION = 1
export const MEMO_DRAFT_DEBOUNCE_MS = 500
export const MEMO_SYNC_POLL_MS = 25_000

export const MEMO_SHARE_EXPIRY_DAYS = [0, 1, 7, 30] as const
export const MEMO_TRASH_TTL_SECONDS = 30 * 24 * 60 * 60
export const MEMO_VERSION_TTL_SECONDS = 30 * 24 * 60 * 60

export const MEMO_PAT_PREFIX = 'memo_pat_'
export const MEMO_PAT_BYTES = 32

export const MEMO_WEBHOOK_SECRET_PREFIX = 'whsec_'
export const MEMO_WEBHOOK_TIMEOUT_MS = 10_000
export const MEMO_WEBHOOK_MAX_BYTES = 64 * 1024
export const MEMO_WEBHOOK_MAX_ATTEMPTS = 6
export const MEMO_WEBHOOK_RETENTION_SECONDS = 7 * 24 * 60 * 60

export const MEMO_IMPORT_CHUNK_BYTES = 2 * 1024 * 1024
export const MEMO_IMPORT_MAX_ENTRIES = 1_000_000
export const MEMO_IMPORT_MANIFEST_MAX_BYTES = 1024 * 1024
export const MEMO_IMPORT_RECORD_MAX_BYTES = 4 * 1024 * 1024
export const MEMO_IMPORT_CONTENT_MAX_BYTES = 64 * 1024 * 1024
export const MEMO_IMPORT_EXPANDED_MAX_BYTES = 64 * 1024 * 1024
export const MEMO_IMPORT_EXPANSION_RATIO = 64
export const MEMO_IMPORT_SESSION_TTL_MS = 30 * 60 * 1000
export const MEMO_IMPORT_MAX_ACTIVE_SESSIONS = 3
export const MEMO_IMPORT_MAX_STAGED_BYTES = 128 * 1024 * 1024
export const MEMO_IMPORT_COMMIT_BATCH_SIZE = 5
export const MEMO_IMPORT_COMMIT_LEASE_MS = 60 * 1000

export const MEMO_LINK_METADATA_TTL_MS = 24 * 60 * 60 * 1000
export const MEMO_LINK_METADATA_BATCH_MAX = 10

export const MEMO_AI_TRANSCRIBE_MAX_BYTES = 25 * 1024 * 1024
export const MEMO_AI_TRANSCRIBE_PER_HOUR = 20

export const MEMO_TAG_RULE_MAX_LENGTH = 256
export const MEMO_TAG_RULE_MAX_COUNT = 100
export const MEMO_REACTIONS_MAX = 32
export const MEMO_ATTACHMENT_IDS_MAX = 50

export const MEMO_DISPLAY_DEFAULTS: MemoDisplayPreferences = {
  columns: 'auto',
  compact: false,
  linkPreview: true,
  timeBasis: 'created',
  order: 'desc',
}

export const MEMO_PREFERENCES_DEFAULTS: MemoPreferences = {
  defaultVisibility: MEMO_DEFAULT_VISIBILITY,
  enableDoubleClickEdit: true,
  saveMediaMetadata: true,
  reactions: [...MEMO_DEFAULT_REACTIONS],
  tagRules: [],
  enableLinkPreview: true,
  enableReverseGeocoding: false,
  transcriptionProviderId: null,
  transcriptionModel: null,
  transcriptionLanguage: '',
  transcriptionPrompt: '',
  maskAutoLockMinutes: 30,
  relockOnNavigate: true,
}
