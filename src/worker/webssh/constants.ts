export const WEBSSH_API_PREFIX = '/api/webssh'
export const WEBSSH_PAGE_PATH = '/webssh'
export const WEBSSH_REPLAY_PAGE_PREFIX = '/w/'

export const WEBSSH_TICKET_TTL_MS = 60_000
/** The one-time ticket rides an HttpOnly cookie scoped to that session's upgrade path. */
export const WEBSSH_WS_TICKET_COOKIE = 'inkstone_webssh_ticket'

export const WEBSSH_MAX_ACTIVE_SESSIONS_PER_USER = 3

export const WEBSSH_FORWARD_TTL_MS = 8 * 60 * 1000
export const WEBSSH_FORWARD_MAX_ACTIVE_PER_SESSION = 4
export const WEBSSH_FORWARD_MAX_PENDING_PER_SESSION = 4
export const WEBSSH_FORWARD_TIMEOUT_MS = 30_000
export const WEBSSH_FORWARD_MAX_REQUEST_BYTES = 16 * 1024 * 1024
export const WEBSSH_FORWARD_MAX_RESPONSE_BYTES = 32 * 1024 * 1024
export const WEBSSH_FORWARD_MAX_PATH_LENGTH = 4096
export const WEBSSH_FORWARD_RULE_NAME_MAX = 80

export const WEBSSH_MAX_FRAME_BYTES = 64 * 1024
export const WEBSSH_MAX_QUEUED_INPUT_BYTES = 1024 * 1024

/** The TCP open phase is bounded below the SSH handshake budget so a silent socket fails early. */
export const WEBSSH_CONNECT_TIMEOUT_MS = 15_000

/** An idle terminal is closed after twenty minutes (plan D-01/R-02). */
export const WEBSSH_IDLE_TIMEOUT_MS = 20 * 60 * 1000

/** `last_activity_at` is persisted at this cadence instead of on every output chunk. */
export const WEBSSH_ACTIVITY_PERSIST_MS = 30_000

/** A disconnected browser may resume the same Durable Object during this grace period. */
export const WEBSSH_RECONNECT_GRACE_MS = 2 * 60_000
export const WEBSSH_PENDING_TTL_MS = WEBSSH_TICKET_TTL_MS + WEBSSH_RECONNECT_GRACE_MS
export const WEBSSH_MAX_SESSION_LIFETIME_MS = 24 * 60 * 60_000

/** Outbound abuse brakes; the auth-failure circuit is persisted through audit events. */
export const WEBSSH_SESSION_CREATE_RATE_PER_MINUTE = 20
export const WEBSSH_EGRESS_TEST_RATE_PER_MINUTE = 10
export const WEBSSH_AUTH_FAILURE_WINDOW_MS = 5 * 60_000
export const WEBSSH_AUTH_FAILURE_THRESHOLD = 5
export const WEBSSH_AUTH_FAILURE_COOLDOWN_MS = 60_000

/** Output that arrives before `ready` is held briefly rather than dropped (bounded). */
export const WEBSSH_PRE_READY_OUTPUT_LIMIT = 256 * 1024

/** The host form's initial command limit; it is written once after the shell is ready. */
export const WEBSSH_MAX_INITIAL_COMMAND_LENGTH = 4096

/** Session recordings are opt-in per account and expire thirty days after they start. */
export const WEBSSH_RECORDING_RETENTION_DAYS = 30
export const WEBSSH_RECORDING_RETENTION_MS = WEBSSH_RECORDING_RETENTION_DAYS * 24 * 60 * 60 * 1000

/**
 * One cast event is split at this many UTF-16 code units so a single NDJSON line stays well inside a
 * replay slice; concatenating the decoded events still yields the original byte stream.
 */
export const WEBSSH_RECORDING_EVENT_CHARS = 4096

/**
 * R2 multipart parts must be at least 5 MiB except the last one. The recorder only switches from a
 * single `put` to multipart once the buffered cast crosses this bound — so the buffer ceiling must
 * leave room above it for output that keeps arriving while a part uploads.
 */
export const WEBSSH_RECORDING_PART_BYTES = 5 * 1024 * 1024
export const WEBSSH_RECORDING_MAX_BUFFER_BYTES = 16 * 1024 * 1024
export const WEBSSH_RECORDING_MAX_TOTAL_BYTES = 64 * 1024 * 1024

/** Output held while the recorder is still starting (before the start promise resolves). */
export const WEBSSH_RECORDING_PENDING_LIMIT = 1024 * 1024

/** Replay slices are byte-addressed and bounded so one request never reads a whole recording. */
export const WEBSSH_RECORDING_SLICE_DEFAULT_BYTES = 64 * 1024
export const WEBSSH_RECORDING_SLICE_MAX_BYTES = 512 * 1024

/** How many expired recordings one retention fire processes. */
export const WEBSSH_RECORDING_PURGE_BATCH = 100
