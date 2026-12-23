/**
 * Cryptographically secure random password generator.
 */

export interface PasswordGeneratorOptions {
  length: number
  uppercase: boolean
  lowercase: boolean
  numbers: boolean
  symbols: boolean
  customSymbols: string
}

export const DEFAULT_CUSTOM_SYMBOLS = '!@#$%^&*()_+-=,.<>?/\\|[]{}:;"\'`~'

export const DEFAULT_GENERATOR_OPTIONS: PasswordGeneratorOptions = {
  length: 16,
  uppercase: true,
  lowercase: true,
  numbers: true,
  symbols: true,
  customSymbols: DEFAULT_CUSTOM_SYMBOLS,
}

function getRandomInt(max: number): number {
  if (!Number.isInteger(max) || max <= 0) return 0
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    // A password built from Math.random is not a password. There is no safe fallback, so this is an
    // error rather than a quietly weaker result.
    throw new Error('A secure random source is not available in this browser')
  }
  if (max === 1) return 0
  // Rejection sampling removes the modulo bias a plain `% max` leaves on 2^32.
  const array = new Uint32Array(1)
  const limit = Math.floor(0x1_0000_0000 / max) * max
  do {
    crypto.getRandomValues(array)
  } while (array[0]! >= limit)
  return array[0]! % max
}

const PASSPHRASE_WORDS = [
  'acorn', 'amber', 'anchor', 'apple', 'april', 'arrow', 'atlas', 'autumn',
  'badge', 'baker', 'bamboo', 'beach', 'beacon', 'berry', 'birch', 'bison',
  'blade', 'bloom', 'board', 'boat', 'bonus', 'bottle', 'boulder', 'branch',
  'brave', 'bread', 'breeze', 'bridge', 'bright', 'brook', 'brush', 'bucket',
  'cabin', 'cable', 'cactus', 'camel', 'canal', 'candle', 'canoe', 'canyon',
  'carbon', 'cargo', 'castle', 'cedar', 'cello', 'chalk', 'cherry', 'chest',
  'cinder', 'circle', 'citrus', 'clay', 'clear', 'cliff', 'cloud', 'clover',
  'cobalt', 'coffee', 'comet', 'copper', 'coral', 'cosmic', 'cotton', 'cougar',
  'crater', 'creek', 'crisp', 'crown', 'crystal', 'daisy', 'dance', 'dawn',
  'delta', 'desert', 'dew', 'diamond', 'dolphin', 'donut', 'dragon', 'dream',
  'drift', 'drum', 'dune', 'eagle', 'earth', 'echo', 'elder', 'ember',
  'emerald', 'fable', 'falcon', 'fang', 'feather', 'fern', 'fiddle', 'field',
  'finch', 'flame', 'flask', 'flint', 'flora', 'flute', 'forest', 'fossil',
  'fox', 'frost', 'garden', 'garnet', 'gecko', 'ginger', 'glacier', 'glass',
  'globe', 'gold', 'granite', 'grape', 'grass', 'grove', 'hammer', 'harbor',
  'harvest', 'hazel', 'heart', 'hedge', 'honey', 'horizon', 'horse', 'frost',
  'iris', 'island', 'ivory', 'jade', 'jaguar', 'jasmine', 'jelly', 'jewel',
  'jolly', 'journey', 'juniper', 'kayak', 'kernel', 'kettle', 'koala', 'lagoon',
  'lantern', 'lark', 'laser', 'laurel', 'lemon', 'lily', 'linen', 'lively',
  'lobster', 'lotus', 'lunar', 'lynx', 'magic', 'magnet', 'mango', 'maple',
  'marble', 'meadow', 'melon', 'meteor', 'mint', 'mirror', 'mist', 'moon',
  'moss', 'mountain', 'muse', 'nectar', 'night', 'noble', 'nomad', 'north',
  'nova', 'oak', 'oasis', 'ocean', 'olive', 'onyx', 'opal', 'orbit',
  'orchid', 'otter', 'owl', 'panda', 'paper', 'peach', 'pearl', 'pebble',
  'pelican', 'pepper', 'petal', 'piano', 'pine', 'planet', 'plum', 'polar',
  'pond', 'poppy', 'prairie', 'prism', 'pulse', 'quartz', 'quiet', 'quill',
  'rabbit', 'radar', 'rain', 'raven', 'reef', 'ribbon', 'river', 'robin',
  'rocket', 'rose', 'ruby', 'rustic', 'saffron', 'sage', 'sail', 'salmon',
  'sandy', 'sapphire', 'scarlet', 'seal', 'shadow', 'shell', 'shore', 'silver',
  'sky', 'slate', 'snow', 'solar', 'sonnet', 'spark', 'sparrow', 'spice',
  'spring', 'spruce', 'star', 'stone', 'storm', 'stream', 'summit', 'sunset',
  'swift', 'tango', 'teal', 'thunder', 'tiger', 'timber', 'topaz', 'trail',
  'tulip', 'tundra', 'turtle', 'twilight', 'umber', 'valley', 'velvet', 'violet',
  'vista', 'wander', 'water', 'whale', 'wheat', 'willow', 'wind', 'winter',
  'wolf', 'wren', 'yarrow', 'zephyr', 'zenith', 'zinnia',
]

export interface PassphraseOptions {
  wordCount: number
  separator: string
  capitalize: boolean
  includeNumber: boolean
}

export const DEFAULT_PASSPHRASE_OPTIONS: PassphraseOptions = {
  wordCount: 6,
  separator: '-',
  capitalize: false,
  includeNumber: true,
}

/** Diceware-style passphrase from a built-in vocabulary, using the same CSPRNG as passwords. */
export function generatePassphrase(options: Partial<PassphraseOptions> = {}): string {
  const merged = { ...DEFAULT_PASSPHRASE_OPTIONS, ...options }
  const count = Math.max(3, Math.min(12, Math.trunc(merged.wordCount)))
  const separator = merged.separator.slice(0, 4)
  const words: string[] = []
  for (let index = 0; index < count; index += 1) {
    const word = PASSPHRASE_WORDS[getRandomInt(PASSPHRASE_WORDS.length)]!
    words.push(merged.capitalize ? word[0]!.toUpperCase() + word.slice(1) : word)
  }
  if (merged.includeNumber) {
    words.push(String(getRandomInt(10000)).padStart(4, '0'))
  }
  return words.join(separator)
}

const USERNAME_ADJECTIVES = ['calm', 'bright', 'swift', 'lucky', 'quiet', 'bold', 'kind', 'sunny']
const USERNAME_NOUNS = ['fox', 'owl', 'panda', 'river', 'cloud', 'maple', 'stone', 'ember']

/** Neutral random handle for sites that ask for a username rather than an email. */
export function generateUsername(): string {
  const adjective = USERNAME_ADJECTIVES[getRandomInt(USERNAME_ADJECTIVES.length)]!
  const noun = USERNAME_NOUNS[getRandomInt(USERNAME_NOUNS.length)]!
  const suffix = getRandomInt(10000)
  return `${adjective}_${noun}_${String(suffix).padStart(4, '0')}`
}

export function generateRandomPassword(options: Partial<PasswordGeneratorOptions> = {}): string {
  const merged: PasswordGeneratorOptions = {
    ...DEFAULT_GENERATOR_OPTIONS,
    ...options,
  }

  const length = Math.max(1, Math.min(256, merged.length))
  // Each pool is deduplicated: a symbol typed twice in `customSymbols` would otherwise be twice as
  // likely as every other one, which is a weighting nobody asked for.
  const pools: string[] = []
  if (merged.uppercase) pools.push('ABCDEFGHIJKLMNOPQRSTUVWXYZ')
  if (merged.lowercase) pools.push('abcdefghijklmnopqrstuvwxyz')
  if (merged.numbers) pools.push('0123456789')
  if (merged.symbols && merged.customSymbols.length > 0) {
    pools.push([...new Set(merged.customSymbols)].join(''))
  }

  if (pools.length === 0) return ''

  const allChars = pools.join('')
  const result: string[] = []

  // Ensure at least one character from each selected charset when length allows
  if (length >= pools.length) {
    for (const pool of pools) {
      result.push(pool[getRandomInt(pool.length)])
    }
  }

  while (result.length < length) {
    result.push(allChars[getRandomInt(allChars.length)])
  }

  // Fisher-Yates shuffle
  for (let i = result.length - 1; i > 0; i--) {
    const j = getRandomInt(i + 1)
    const temp = result[i]
    result[i] = result[j]
    result[j] = temp
  }

  return result.join('')
}
