/** Image prompt preview parsing, variable normalization and constraint helpers. */
export const IMAGE_PROMPT_MAX_VARIABLES = 5

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Turns a vision answer into the reference project's preview: a JSON prompt object plus the variable
 * defaults it embedded.
 *
 * Models routinely wrap the JSON in a code fence, use a stringified `prompt`, or write `{name}` where
 * the template asked for `{{name}}`; all of that is normalised here. A response that cannot be parsed
 * still yields its raw text, so a reader never loses the model's answer to a strict parser.
 */
export function normalizeImagePromptPreview(rawText: string): { prompt: string; variableDefaults: Record<string, string>; rawText: string } {
  let parsed: Record<string, unknown>
  try {
    parsed = parseImagePromptJson(rawText)
  } catch {
    return { prompt: '', variableDefaults: {}, rawText }
  }
  const defaults = normalizeImageVariableDefaults(
    isRecord(parsed.defaults) ? parsed.defaults : isRecord(parsed.variableDefaults) ? parsed.variableDefaults : {},
  )
  let promptObject: Record<string, unknown>
  try {
    promptObject = resolveImagePromptObject(parsed.prompt ?? parsed.promptJson ?? parsed)
  } catch {
    return { prompt: '', variableDefaults: {}, rawText }
  }
  const normalized = normalizeImagePromptObject(promptObject, Object.keys(defaults))
  const constrained = constrainImagePromptVariables(normalized, defaults)
  const variableNamesFound = scanImagePromptVariables(constrained)
  return {
    prompt: JSON.stringify(constrained, null, 2),
    variableDefaults: variableNamesFound.slice(0, IMAGE_PROMPT_MAX_VARIABLES).reduce<Record<string, string>>((out, name) => {
      out[name] = defaults[name] ?? ''
      return out
    }, {}),
    rawText,
  }
}

export function parseImagePromptJson(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  const jsonText = start >= 0 && end >= start ? candidate.slice(start, end + 1) : candidate
  const parsed = JSON.parse(jsonText) as unknown
  if (!isRecord(parsed)) throw new Error('The model answer is not a JSON object')
  return parsed
}

export function resolveImagePromptObject(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value
  if (typeof value === 'string') {
    const parsed = JSON.parse(value) as unknown
    if (isRecord(parsed)) return parsed
  }
  throw new Error('The model answer has no usable prompt object')
}

export function normalizeImageVariableDefaults(value: Record<string, unknown>): Record<string, string> {
  const defaults: Record<string, string> = {}
  for (const [rawName, rawValue] of Object.entries(value)) {
    const name = rawName.trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue
    if (typeof rawValue !== 'string') continue
    const trimmed = rawValue.trim()
    if (!trimmed) continue
    defaults[name] = trimmed
  }
  return defaults
}

export function normalizeImagePromptObject(value: Record<string, unknown>, knownVariables: string[]): Record<string, unknown> {
  const known = new Set(knownVariables)
  const normalizeString = (content: string): string => {
    // The template's delimiter switch makes the model emit `{{name}}` literally, but models often
    // fall back to single braces or quote the name with the full-width corner brackets below.
    let normalized = content.replace(/(?<!\{)\{([A-Za-z_][A-Za-z0-9_]*)\}(?!\})/g, '{{$1}}')
    normalized = normalized.replace(/[\u300c\u300e]([A-Za-z_][A-Za-z0-9_]*)[\u300d\u300f]/g, (match, name: string) => (known.has(name) ? `{{${name}}}` : match))
    return normalized
  }
  const normalize = (current: unknown): unknown => {
    if (typeof current === 'string') return normalizeString(current)
    if (Array.isArray(current)) return current.map((item) => normalize(item))
    if (isRecord(current)) return Object.fromEntries(Object.entries(current).map(([key, child]) => [key, normalize(child)]))
    return current
  }
  return normalize(value) as Record<string, unknown>
}

export function scanImagePromptVariables(value: unknown): string[] {
  const found: string[] = []
  const visit = (current: unknown) => {
    if (typeof current === 'string') {
      for (const match of current.matchAll(/\{\{\{?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}\}?/g)) {
        if (match[1] && !found.includes(match[1])) found.push(match[1])
      }
      return
    }
    if (Array.isArray(current)) {
      for (const item of current) visit(item)
      return
    }
    if (isRecord(current)) for (const child of Object.values(current)) visit(child)
  }
  visit(value)
  return found
}

export function constrainImagePromptVariables(promptObject: Record<string, unknown>, defaults: Record<string, string>): Record<string, unknown> {
  const kept = new Set(scanImagePromptVariables(promptObject).slice(0, IMAGE_PROMPT_MAX_VARIABLES))
  const replace = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return value.replace(/\{\{\{?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}\}?/g, (match, name: string) => (
        kept.has(name) ? `{{${name}}}` : defaults[name] ?? match
      ))
    }
    if (Array.isArray(value)) return value.map((item) => replace(item))
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, replace(child)]))
    return value
  }
  return replace(promptObject) as Record<string, unknown>
}
