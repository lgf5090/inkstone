/**
 * Parser and contract for the `button` fence. A button only names actions from this fixed
 * whitelist; arbitrary script strings never cross this boundary, so a shared note cannot hide
 * executable code inside a harmless-looking button.
 */
import { parse as parseYaml } from 'yaml'

export const NOTE_BUTTON_LABEL_MAX = 80
export const NOTE_BUTTON_ICON_MAX = 16
export const NOTE_BUTTON_ACTIONS_MAX = 8
const NOTE_BUTTON_KEY_MAX = 80
const NOTE_BUTTON_VALUE_MAX = 500
const NOTE_BUTTON_ID_MAX = 100

export type NoteButtonStyle = 'default' | 'primary' | 'danger'

export type NoteButtonAction =
  | { type: 'appendTemplate'; templateId: string }
  | { type: 'createFromTemplate'; templateId: string; title?: string; folderId?: string }
  | { type: 'setProperty'; key: string; value: string | number | boolean }
  | { type: 'openNote'; noteId?: string; title?: string }

export interface NoteButtonSpec {
  label: string
  icon?: string
  style: NoteButtonStyle
  actions: NoteButtonAction[]
}

const STYLES: readonly NoteButtonStyle[] = ['default', 'primary', 'danger']

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function boundedText(value: unknown, max: number, allowEmpty = false): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if ((!allowEmpty && !trimmed) || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  return trimmed
}

function parseAction(raw: unknown): NoteButtonAction | null {
  const record = asRecord(raw)
  if (!record || typeof record.type !== 'string') return null
  switch (record.type) {
    case 'appendTemplate': {
      const templateId = boundedText(record.templateId, NOTE_BUTTON_ID_MAX)
      return templateId ? { type: 'appendTemplate', templateId } : null
    }
    case 'createFromTemplate': {
      const templateId = boundedText(record.templateId, NOTE_BUTTON_ID_MAX)
      if (!templateId) return null
      const title = record.title === undefined ? undefined : boundedText(record.title, NOTE_BUTTON_LABEL_MAX)
      if (record.title !== undefined && !title) return null
      const folderId = record.folderId === undefined ? undefined : boundedText(record.folderId, NOTE_BUTTON_ID_MAX)
      if (record.folderId !== undefined && !folderId) return null
      return {
        type: 'createFromTemplate',
        templateId,
        ...(title ? { title } : {}),
        ...(folderId ? { folderId } : {}),
      }
    }
    case 'setProperty': {
      const key = boundedText(record.key, NOTE_BUTTON_KEY_MAX)
      if (!key) return null
      const value = record.value
      if (typeof value === 'string') {
        if (value.length > NOTE_BUTTON_VALUE_MAX) return null
        return { type: 'setProperty', key, value }
      }
      if (typeof value === 'number' && Number.isFinite(value)) return { type: 'setProperty', key, value }
      if (typeof value === 'boolean') return { type: 'setProperty', key, value }
      return null
    }
    case 'openNote': {
      const noteId = record.noteId === undefined ? undefined : boundedText(record.noteId, NOTE_BUTTON_ID_MAX)
      const title = record.title === undefined ? undefined : boundedText(record.title, NOTE_BUTTON_LABEL_MAX)
      if (record.noteId !== undefined && !noteId) return null
      if (record.title !== undefined && !title) return null
      if (!noteId && !title) return null
      return {
        type: 'openNote',
        ...(noteId ? { noteId } : {}),
        ...(title ? { title } : {}),
      }
    }
    default:
      return null
  }
}

function validateButtonSpec(value: unknown): NoteButtonSpec | null {
  const record = asRecord(value)
  if (!record) return null
  const label = boundedText(record.label, NOTE_BUTTON_LABEL_MAX)
  if (!label) return null
  let icon: string | undefined
  if (record.icon !== undefined) {
    const parsedIcon = boundedText(record.icon, NOTE_BUTTON_ICON_MAX)
    if (!parsedIcon || /[<>]/.test(parsedIcon)) return null
    icon = parsedIcon
  }
  const style = record.style === undefined ? 'default' : record.style
  if (typeof style !== 'string' || !(STYLES as readonly string[]).includes(style)) return null
  const rawActions = record.actions
  if (!Array.isArray(rawActions) || rawActions.length === 0 || rawActions.length > NOTE_BUTTON_ACTIONS_MAX) return null
  const actions: NoteButtonAction[] = []
  for (const rawAction of rawActions) {
    const action = parseAction(rawAction)
    if (!action) return null
    actions.push(action)
  }
  return { label, ...(icon ? { icon } : {}), style: style as NoteButtonStyle, actions }
}

/** Reads a YAML or JSON button declaration; anything outside the contract returns null. */
export function parseNoteButtonSpec(source: string): NoteButtonSpec | null {
  if (source.length > 8000) return null
  let parsed: unknown
  try {
    parsed = parseYaml(source)
  } catch {
    // Invalid YAML falls back to the plain code block rather than throwing during markdown render.
    return null
  }
  return validateButtonSpec(parsed)
}

/** Parses the serialized JSON stored on a rendered button element. */
export function parseSerializedNoteButtonSpec(value: string): NoteButtonSpec | null {
  if (!value || value.length > 8000) return null
  try {
    return validateButtonSpec(JSON.parse(value))
  } catch {
    // A tampered or truncated data attribute renders as an inert button instead of throwing.
    return null
  }
}