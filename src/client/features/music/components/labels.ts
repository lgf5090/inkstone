/** Typed access to the music, shared and API locale fragments used by the music feature. */
import type { MusicMessageKey } from '@shared/music/i18n-keys'
import { t } from '../../../lib/i18n'

type MusicTextParams = Record<string, string | number | boolean | null | undefined>

export type { MusicMessageKey } from '@shared/music/i18n-keys'

export function musicText(key: MusicMessageKey, params?: MusicTextParams): string {
  return t(key, params)
}
