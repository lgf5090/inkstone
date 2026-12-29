import type { MessageKey } from '@shared/locales/en-US'

/** Locale keys that the music feature and its shared helpers are allowed to address directly. */
export type MusicMessageKey = Extract<MessageKey, `music.${string}` | `common.${string}` | `api.${string}`>
