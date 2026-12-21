/** Assistant skill records and bundle transfer shapes. */
import type { AssistantTurnScope } from './assistant-messages'
/** One saved skill: the reader's own words, plus the arrangement they travel with. */
export const MAX_SKILL_TITLE_CHARS = 120

export const MAX_SKILL_CONTENT_CHARS = 8_000

/**
 * Long enough for one emoji, including the multi-code-point ones a family or a flag is written with —
 * `👨‍👩‍👧` is five UTF-16 units — and short enough that nothing but an icon fits.
 */
export const MAX_SKILL_ICON_CHARS = 8

export interface AssistantSkill {
  id: string
  title: string
  content: string
  /** Free-text grouping; empty means the skill is unfiled. */
  group: string
  /** The emoji it wears in the library; empty means it shows the generic glyph. */
  icon: string
  /**
   * What applying the skill arranges for the turn, in the same shapes the composer's own `/` and `#`
   * picks use. A skill that only carries words has three empty bindings, which is how every one written
   * before these columns existed still reads.
   */
  tools: string[]
  scopes: AssistantTurnScope[]
  /** Whichever model should answer; null leaves the reader's current pick alone. */
  modelId: string | null
  /** A saved prompt or a Skill package. The body lives in `content` for both. */
  kind?: 'prompt' | 'skill'
  /** One line the catalog can show when the body is loaded on demand. */
  description?: string
  /** Whether the body is always injected or only named until the model asks for it. */
  loadMode?: 'full' | 'on_demand'
  enabled?: boolean
  source?: 'user' | 'builtin' | 'github'
  position?: number
  createdAt: number
  updatedAt: number
}

/**
 * What the reader writes into a skill, as opposed to what comes back.
 *
 * Every field is optional because both halves of an edit arrive from the same form and the server keeps
 * whatever the request did not name; the timestamps and id are the server's to assign.
 */
export interface AssistantSkillInput {
  title?: string
  content?: string
  group?: string
  icon?: string
  tools?: string[]
  scopes?: AssistantTurnScope[]
  modelId?: string | null
  kind?: 'prompt' | 'skill'
  description?: string
  loadMode?: 'full' | 'on_demand'
  enabled?: boolean
  source?: 'user' | 'builtin' | 'github'
}

/**
 * One skill as it travels in a bundle: everything the reader wrote, and nothing the server assigns.
 *
 * The id and the timestamps are left out on purpose — a skill that lands on another machine is a new row
 * there, not the same row seen twice, and an id from someone else's account would either collide with a
 * row that already exists or dangle after a delete. The bindings do travel, because half of what makes a
 * skill a skill is the arrangement: `tools` are the built-in registry's own names, which mean the same
 * thing everywhere, while a folder id or a model id that the importing account does not have is dropped
 * on the way in rather than failing the file.
 */
export interface AssistantSkillExport {
  title: string
  content: string
  group: string
  icon: string
  tools: string[]
  scopes: AssistantTurnScope[]
  modelId: string | null
  kind?: 'prompt' | 'skill'
  description?: string
  loadMode?: 'full' | 'on_demand'
  enabled?: boolean
}

/** The file a reader downloads, and the shape an import reads back. */
export interface AssistantSkillBundle {
  /** The bundle's own shape version, so a later reader can tell what it is looking at. */
  version: number
  skills: AssistantSkillExport[]
}

export const SKILL_BUNDLE_VERSION = 1

/** As many skills as the list route will hand over in one read, so an export never silently truncates. */
export const MAX_SKILL_BUNDLE_SKILLS = 500

/** The reader's library as the file it downloads. */
export function skillBundleOf(skills: readonly AssistantSkill[]): AssistantSkillBundle {
  return {
    version: SKILL_BUNDLE_VERSION,
    skills: skills.map((skill) => ({
      title: skill.title,
      content: skill.content,
      group: skill.group,
      icon: skill.icon,
      tools: skill.tools,
      scopes: skill.scopes,
      modelId: skill.modelId,
      kind: skill.kind,
      description: skill.description,
      loadMode: skill.loadMode,
      enabled: skill.enabled,
    })),
  }
}

/**
 * The entries a downloaded file holds, or `null` when the parsed JSON is not a bundle at all.
 *
 * A bare array is read as well as the bundle object, because a reader who hand-writes one skill should
 * not have to guess at a version envelope. The entries themselves are handed on unread: what an entry
 * may contain is the server's question, and answering it in two places is how the two answers drift.
 */
export function skillBundleEntries(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { skills?: unknown }).skills)) {
    return (parsed as { skills: unknown[] }).skills
  }
  return null
}

/** Why one entry of an imported file could not be used, in codes the client turns into its own words. */
export type SkillImportSkip = 'shape' | 'empty'

export interface SkillImportResult {
  imported: number
  skipped: { title: string, reason: SkillImportSkip }[]
}
