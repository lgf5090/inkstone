/**
 * The Unicode 15 emoji set: every glyph the picker can offer, with the words that find it.
 *
 * Generated once from `@emoji-mart/data` 1.2.1 (`sets/15/native.json`, MIT (c) Missive, which
 * derives it from the Unicode CLDR and emojilib), with the Han keywords merged in from this
 * repo's own curated icon catalog. Do not hand-edit: `keywords` holds only ASCII search words,
 * never the code, the aliases or the glyphs themselves.
 */
import type { EmojiUnicodeGroup } from './emoji-unicode'
import { EMOJI_UNICODE_PEOPLE } from './emoji-unicode-data-people'
import { EMOJI_UNICODE_NATURE } from './emoji-unicode-data-nature'
import { EMOJI_UNICODE_FOODS } from './emoji-unicode-data-foods'
import { EMOJI_UNICODE_ACTIVITY } from './emoji-unicode-data-activity'
import { EMOJI_UNICODE_PLACES } from './emoji-unicode-data-places'
import { EMOJI_UNICODE_OBJECTS } from './emoji-unicode-data-objects'
import { EMOJI_UNICODE_SYMBOLS } from './emoji-unicode-data-symbols'
import { EMOJI_UNICODE_FLAGS } from './emoji-unicode-data-flags'

export const EMOJI_UNICODE_GROUPS: EmojiUnicodeGroup[] = [
  EMOJI_UNICODE_PEOPLE,
  EMOJI_UNICODE_NATURE,
  EMOJI_UNICODE_FOODS,
  EMOJI_UNICODE_ACTIVITY,
  EMOJI_UNICODE_PLACES,
  EMOJI_UNICODE_OBJECTS,
  EMOJI_UNICODE_SYMBOLS,
  EMOJI_UNICODE_FLAGS,
]
