/** Assistant skill, cursor-command and skill bundle transfer routes. */
import { Hono } from 'hono'
import { CURSOR_COMMAND_EXECUTIONS, MAX_CURSOR_COMMAND_INSTRUCTION_CHARS, MAX_CURSOR_COMMAND_LABEL_CHARS, MAX_CURSOR_COMMANDS, MAX_SKILL_CONTENT_CHARS, MAX_SKILL_ICON_CHARS, MAX_SKILL_TITLE_CHARS, MAX_SKILL_BUNDLE_SKILLS, skillBundleOf, type SkillImportSkip } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'
import { AssistantStore } from '../assistant/store'
import { optionalSkillText, pinnedScopes, pinnedTools, requiredId, store, text } from './assistant-route-support'
export const skillRoutes = new Hono<AppBindings>()
// -------------------------------------------------------------------- skills

/** The reader's own skill library, the words behind the composer's `/` and ➕ entries. */
skillRoutes.get('/skills', async (c) => {
  const query = c.req.query('q')?.trim().slice(0, 200)
  const group = c.req.query('group')?.trim().slice(0, 60)
  const s = store(c)
  const skills = await s.listSkills({
    ...(query ? { query } : {}),
    ...(group ? { group } : {}),
    limit: Math.min(500, Math.max(1, Number(c.req.query('limit')) || 200)),
  })
  return c.json({ skills })
})

/**
 * The model a saved skill asks for, kept only when this account actually has it.
 *
 * A skill names its model by id and the reader may delete that model later, so the check happens where
 * the mistake is still fixable: an answer that quietly came from a different model than the skill asked
 * for is the kind of wrong that reads as the model's own behaviour.
 */
export async function pinnedModel(s: AssistantStore, value: unknown): Promise<string | null> {
  if (value === null) return null
  if (typeof value !== 'string' || !isValidId(value) || !(await s.getModel(value))) {
    throw ApiError.badRequest('Choose one of your own models, or none.')
  }
  return value
}

skillRoutes.post('/skills', async (c) => {
  // A skill is prose: the small limit is for ids and flags, and 8 KB would refuse a paragraph.
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const s = store(c)
  // Either half may be empty on its own — a skill can be a block of text with no name, or a name the
  // reader fills in later — so neither goes through `text`, which refuses an empty value outright.
  const title = optionalSkillText(body.title, MAX_SKILL_TITLE_CHARS)
  const content = optionalSkillText(body.content, MAX_SKILL_CONTENT_CHARS)
  if (!title && !content) throw ApiError.badRequest('A skill needs a title or the words themselves.')
  const skill = await s.insertSkill({
    title: title || content.slice(0, 40),
    content,
    group: body.group === undefined ? '' : optionalSkillText(body.group, 60),
    // One emoji, not prose: the limit is the multi-code-point forms a family or a flag is written with.
    icon: optionalSkillText(body.icon, MAX_SKILL_ICON_CHARS),
    // The three bindings are a turn preset: the same two lists the composer pins with `/` and `#`, read
    // through the same filter, because a saved skill must not reach past the turn it stands for.
    tools: pinnedTools(body.tools),
    scopes: pinnedScopes(body.scopes),
    modelId: body.modelId === undefined ? null : await pinnedModel(s, body.modelId),
    kind: body.kind === 'skill' ? 'skill' : 'prompt',
    description: optionalSkillText(body.description, 500),
    loadMode: body.loadMode === 'on_demand' ? 'on_demand' : 'full',
    enabled: body.enabled !== false,
  })
  return c.json({ skill }, 201)
})

skillRoutes.patch('/skills/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const updated = await s.updateSkill(id, {
    // Read the same forgiving way the create does: clearing the group, or the words, is an edit a reader
    // is entitled to make, and `text` would answer it with "This cannot be empty."
    ...(body.title !== undefined ? { title: optionalSkillText(body.title, MAX_SKILL_TITLE_CHARS) } : {}),
    ...(body.content !== undefined ? { content: optionalSkillText(body.content, MAX_SKILL_CONTENT_CHARS) } : {}),
    ...(body.group !== undefined ? { group: optionalSkillText(body.group, 60) } : {}),
    ...(body.icon !== undefined ? { icon: optionalSkillText(body.icon, MAX_SKILL_ICON_CHARS) } : {}),
    ...(body.tools !== undefined ? { tools: pinnedTools(body.tools) } : {}),
    ...(body.scopes !== undefined ? { scopes: pinnedScopes(body.scopes) } : {}),
    ...(body.modelId !== undefined ? { modelId: await pinnedModel(s, body.modelId) } : {}),
    ...(body.kind !== undefined ? { kind: body.kind === 'skill' ? 'skill' as const : 'prompt' as const } : {}),
    ...(body.description !== undefined ? { description: optionalSkillText(body.description, 500) } : {}),
    ...(body.loadMode !== undefined ? { loadMode: body.loadMode === 'on_demand' ? 'on_demand' as const : 'full' as const } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled === true } : {}),
  })
  if (!updated) throw ApiError.notFound('Skill not found')
  return c.json({ skill: updated })
})

skillRoutes.delete('/skills/:id', async (c) => {
  const removed = await store(c).deleteSkill(requiredId(c.req.param('id')))
  return c.json({ deleted: removed })
})

export function cursorExecution(value: unknown): (typeof CURSOR_COMMAND_EXECUTIONS)[number] {
  if (typeof value !== 'string' || !(CURSOR_COMMAND_EXECUTIONS as readonly string[]).includes(value)) {
    throw ApiError.badRequest('Unknown execution mode.')
  }
  return value as (typeof CURSOR_COMMAND_EXECUTIONS)[number]
}

skillRoutes.get('/cursor-commands', async (c) => c.json({ commands: await store(c).listCursorCommands() }))

skillRoutes.post('/cursor-commands', async (c) => {
  const s = store(c)
  if ((await s.listCursorCommands()).length >= MAX_CURSOR_COMMANDS) throw ApiError.badRequest('There are too many custom commands.')
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const label = text(body.label, MAX_CURSOR_COMMAND_LABEL_CHARS)
  const instruction = text(body.instruction, MAX_CURSOR_COMMAND_INSTRUCTION_CHARS)
  if (!label || !instruction) throw ApiError.badRequest('A command needs a name and an instruction.')
  const command = await s.createCursorCommand({
    label,
    instruction,
    execution: body.execution === undefined ? 'quick-ask-ask' : cursorExecution(body.execution),
    enabled: body.enabled !== false,
  })
  return c.json({ command }, 201)
})

skillRoutes.patch('/cursor-commands/:id', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const updated = await s.updateCursorCommand(requiredId(c.req.param('id')), {
    ...(body.label !== undefined ? { label: text(body.label, MAX_CURSOR_COMMAND_LABEL_CHARS) } : {}),
    ...(body.instruction !== undefined ? { instruction: text(body.instruction, MAX_CURSOR_COMMAND_INSTRUCTION_CHARS) } : {}),
    ...(body.execution !== undefined ? { execution: cursorExecution(body.execution) } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled === true } : {}),
  })
  if (!updated) throw ApiError.notFound('Command not found')
  return c.json({ command: updated })
})

skillRoutes.delete('/cursor-commands/:id', async (c) => {
  const removed = await store(c).deleteCursorCommand(requiredId(c.req.param('id')))
  if (!removed) throw ApiError.notFound('Command not found')
  return c.json({ deleted: true })
})

/**
 * The whole library as one file.
 *
 * Read from the server rather than from the list the client already holds: the list is paged and
 * search-narrowed, and an export that quietly left out everything past the page would be worse than none.
 */
skillRoutes.get('/skills/export', async (c) => {
  const skills = await store(c).listSkills({ limit: MAX_SKILL_BUNDLE_SKILLS })
  return c.json({ bundle: skillBundleOf(skills) })
})

/**
 * The model an imported skill asks for, kept only when this account has it.
 *
 * Unlike the create route, an id this account has never heard of is dropped rather than refused. A bundle
 * written on another machine names models that do not exist here, and one such name must not throw away
 * the ninety other skills in the same file.
 */
export async function importableModel(s: AssistantStore, value: unknown): Promise<string | null> {
  if (typeof value !== 'string' || !isValidId(value) || !(await s.getModel(value))) return null
  return value
}

/**
 * A bundle read back in, one skill at a time.
 *
 * Each entry goes through the same filters the create route uses, so a file cannot reach past what a
 * reader could have typed: an uncallable tool is dropped, a scope has to be a real id shape, and a model
 * has to be one of this account's. What cannot be read at all is reported rather than failing the file —
 * one malformed skill in a list of ten must not hide the other nine.
 */
skillRoutes.post('/skills/import', async (c) => {
  const body = await readJson<{ skills?: unknown }>(c, JSON_BODY_LIMITS.skillBundle)
  const entries = Array.isArray(body.skills) ? body.skills.slice(0, MAX_SKILL_BUNDLE_SKILLS) : []
  const s = store(c)
  const skipped: { title: string, reason: SkillImportSkip }[] = []
  let imported = 0
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      skipped.push({ title: '', reason: 'shape' })
      continue
    }
    const record = entry as Record<string, unknown>
    const title = optionalSkillText(record.title, MAX_SKILL_TITLE_CHARS)
    const content = optionalSkillText(record.content, MAX_SKILL_CONTENT_CHARS)
    // A skill is a name or the words; an entry with neither is not a skill this app could have saved.
    if (!title && !content) {
      skipped.push({ title: '', reason: 'empty' })
      continue
    }
    await s.insertSkill({
      title: title || content.slice(0, 40),
      content,
      group: optionalSkillText(record.group, 60),
      icon: optionalSkillText(record.icon, MAX_SKILL_ICON_CHARS),
      tools: pinnedTools(record.tools),
      scopes: pinnedScopes(record.scopes),
      modelId: await importableModel(s, record.modelId),
      kind: record.kind === 'skill' ? 'skill' : 'prompt',
      description: optionalSkillText(record.description, 500),
      loadMode: record.loadMode === 'on_demand' ? 'on_demand' : 'full',
      enabled: record.enabled !== false,
      source: record.source === 'github' ? 'github' : 'user',
    })
    imported++
  }
  return c.json({ imported, skipped })
})

/**
 * A Skill written as `SKILL.md` in a public repository.
 *
 * Only two hosts are reachable, and a blob address is rewritten to its raw form before the request: the
 * worker never fetches an address a file named, only one this route assembled from a repository, branch
 * and path. Redirects are followed one hop and re-checked, so a redirect cannot carry the fetch off the
 * allowlist. Nothing from the response is executed; it is text with an optional front matter block.
 */
export async function fetchGithubSkill(rawUrl: string): Promise<{ title: string, description: string, content: string }> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw ApiError.badRequest('That is not a URL.')
  }
  if (url.protocol !== 'https:') throw ApiError.badRequest('Only https addresses are accepted.')
  if (url.hostname === 'github.com') {
    const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/)
    if (!match) throw ApiError.badRequest('Use a link to a SKILL.md file, not a repository page.')
    url = new URL(`https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}/${match[4]}`)
  }
  if (url.hostname !== 'raw.githubusercontent.com') throw ApiError.badRequest('Only github.com and raw.githubusercontent.com are accepted.')
  if (!/\.(md|markdown)$/i.test(url.pathname)) throw ApiError.badRequest('That file is not a Markdown skill.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'manual', headers: { accept: 'text/plain' } })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      let target: URL | null = null
      try { target = location ? new URL(location) : null } catch { target = null }
      if (!target || target.protocol !== 'https:' || target.hostname !== 'raw.githubusercontent.com') {
        throw ApiError.badRequest('The download redirected somewhere this import does not follow.')
      }
      const followed = await fetch(target, { signal: controller.signal, redirect: 'error', headers: { accept: 'text/plain' } })
      if (!followed.ok) throw ApiError.badRequest(`GitHub answered ${followed.status}.`)
      return parseSkillMarkdown(await readTextWithin(followed, 256 * 1024))
    }
    if (!response.ok) throw ApiError.badRequest(`GitHub answered ${response.status}.`)
    return parseSkillMarkdown(await readTextWithin(response, 256 * 1024))
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest(error instanceof Error && error.name === 'AbortError' ? 'GitHub took too long to answer.' : 'The skill could not be downloaded.')
  } finally {
    clearTimeout(timer)
  }
}

export async function readTextWithin(response: Response, maxBytes: number): Promise<string> {
  const text = await response.text()
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw ApiError.badRequest('That skill is too large.')
  return text
}

/** One `---` block at the top, then the body. Anything unreadable is simply not front matter. */
export function parseSkillMarkdown(source: string): { title: string, description: string, content: string } {
  const text = source.replace(/^\uFEFF/, '')
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return { title: '', description: '', content: text.trim() }
  const fields: Record<string, string> = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z_-]+)\s*:\s*(.*)$/)
    if (field) fields[field[1]!.toLocaleLowerCase()] = field[2]!.replace(/^["']|["']$/g, '').trim()
  }
  return {
    title: (fields.name || fields.title || '').slice(0, MAX_SKILL_TITLE_CHARS),
    description: (fields.description || '').slice(0, 500),
    content: (match[2] ?? '').trim(),
  }
}

skillRoutes.post('/skills/github', async (c) => {
  const body = await readJson<{ url?: unknown }>(c, JSON_BODY_LIMITS.small)
  const url = text(typeof body.url === 'string' ? body.url : '', 2_000)
  if (!url) throw ApiError.badRequest('Paste the address of a SKILL.md file.')
  const fetched = await fetchGithubSkill(url)
  const title = fetched.title || fetched.content.split('\n')[0]?.replace(/^#+\s*/, '').slice(0, MAX_SKILL_TITLE_CHARS) || 'Imported skill'
  if (!fetched.content) throw ApiError.badRequest('That file has no instructions in it.')
  const skill = await store(c).insertSkill({
    title,
    content: fetched.content,
    description: fetched.description,
    kind: 'skill',
    loadMode: 'on_demand',
    source: 'github',
  })
  return c.json({ skill }, 201)
})
