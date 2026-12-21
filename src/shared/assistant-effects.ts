/** Client-side tool effect envelopes, including music playback effects. */
/**
 * An instruction the worker hands back to the browser that is playing the music.
 *
 * A tool runs where the store is, and the player runs where the reader is. The effect is the narrow
 * bridge between them: the worker decides *what* should happen, the tab that asked carries it out
 * with the player it already has, and the activity keeps a copy so a reopened thread can say what the
 * assistant did. Nothing here is a path to arbitrary code — every kind names one of the player's own
 * actions.
 */
export type MusicClientEffect =
  | { kind: 'music.play'; trackRefs: string[]; mode: 'replace' | 'append' }
  | { kind: 'music.control'; action: 'pause' | 'resume' | 'next' | 'prev' | 'seek'; value?: number }
  | { kind: 'music.queue'; action: 'add' | 'remove' | 'clear'; trackRefs?: string[] }
  | { kind: 'music.open'; view: 'nowPlaying' | 'lyrics' | 'queue' | 'cloud'; path?: string }

/**
 * A tool result that also carries an effect for the reader's tab.
 *
 * `result` is what the model reads back. A tool that returns only an envelope would leave the model
 * with an object it did not ask for, so the runner substitutes `{ ok: true }` when this is absent.
 */
export interface ToolEffectEnvelope {
  effect: MusicClientEffect
  result?: unknown
}

/** The caps an effect may carry into a stored message row. The plan allows 100 refs per call. */
export const MAX_MUSIC_EFFECT_TRACK_REFS = 100

export const MAX_MUSIC_EFFECT_TRACK_REF_CHARS = 200

export const MAX_MUSIC_EFFECT_PATH_CHARS = 1_024

/** A seek past a day is a unit mistake, not a position. */
export const MAX_MUSIC_EFFECT_SEEK_MS = 24 * 60 * 60 * 1_000

export const MUSIC_CONTROL_ACTIONS = ['pause', 'resume', 'next', 'prev', 'seek'] as const

export const MUSIC_QUEUE_ACTIONS = ['add', 'remove', 'clear'] as const

export const MUSIC_OPEN_VIEWS = ['nowPlaying', 'lyrics', 'queue', 'cloud'] as const

export function isMusicPlayMode(value: unknown): value is 'replace' | 'append' {
  return value === 'replace' || value === 'append'
}

export function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

/** Whether a value is one of the effects this client knows how to run. */
export function isMusicClientEffect(value: unknown): value is MusicClientEffect {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const effect = value as Record<string, unknown>
  switch (effect.kind) {
    case 'music.play':
      return isStringList(effect.trackRefs) && isMusicPlayMode(effect.mode)
    case 'music.control':
      return MUSIC_CONTROL_ACTIONS.includes(effect.action as (typeof MUSIC_CONTROL_ACTIONS)[number])
        && (effect.action !== 'seek'
          || (typeof effect.value === 'number' && Number.isFinite(effect.value) && effect.value >= 0))
    case 'music.queue':
      return MUSIC_QUEUE_ACTIONS.includes(effect.action as (typeof MUSIC_QUEUE_ACTIONS)[number])
        && (effect.trackRefs === undefined || isStringList(effect.trackRefs))
    case 'music.open':
      return MUSIC_OPEN_VIEWS.includes(effect.view as (typeof MUSIC_OPEN_VIEWS)[number])
        && (effect.path === undefined || typeof effect.path === 'string')
    default:
      return false
  }
}

/** Whether a tool result is an envelope rather than the value the model reads. */
export function isToolEffectEnvelope(value: unknown): value is ToolEffectEnvelope {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return isMusicClientEffect((value as Record<string, unknown>).effect)
}

export function clipTrackRefs(value: readonly string[]): string[] {
  return value
    .map((entry) => entry.trim().slice(0, MAX_MUSIC_EFFECT_TRACK_REF_CHARS))
    .filter(Boolean)
    .slice(0, MAX_MUSIC_EFFECT_TRACK_REFS)
}

/** Bounds an effect before it is streamed and stored. */
export function clipMusicClientEffect(effect: MusicClientEffect): MusicClientEffect {
  switch (effect.kind) {
    case 'music.play':
      return { ...effect, trackRefs: clipTrackRefs(effect.trackRefs) }
    case 'music.control':
      return effect.action === 'seek'
        ? { ...effect, value: Math.min(effect.value ?? 0, MAX_MUSIC_EFFECT_SEEK_MS) }
        : { kind: 'music.control', action: effect.action }
    case 'music.queue':
      return effect.trackRefs === undefined
        ? effect
        : { ...effect, trackRefs: clipTrackRefs(effect.trackRefs) }
    case 'music.open':
      return effect.path === undefined
        ? effect
        : { ...effect, path: effect.path.slice(0, MAX_MUSIC_EFFECT_PATH_CHARS) }
  }
}
