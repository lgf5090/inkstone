export const YOUTUBE_MAX_LIBRARY_CHANNELS = 500
export const YOUTUBE_MAX_LIBRARY_PLAYLISTS = 500
export const YOUTUBE_MAX_LIBRARY_TAGS = 500

export const YOUTUBE_MEDIA_RATE_LIMIT = {
  maxAttempts: 120,
  windowMs: 60 * 1000,
  lockMs: 10 * 1000,
} as const

export const YOUTUBE_SEARCH_RATE_LIMIT = {
  maxAttempts: 10,
  windowMs: 10 * 60 * 1000,
  lockMs: 2 * 60 * 1000,
} as const

export const YOUTUBE_API_RATE_LIMIT = {
  maxAttempts: 120,
  windowMs: 60 * 1000,
  lockMs: 30 * 1000,
} as const

export const YOUTUBE_SETTINGS_TEST_RATE_LIMIT = {
  maxAttempts: 6,
  windowMs: 60 * 1000,
  lockMs: 30 * 1000,
} as const
