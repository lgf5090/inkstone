/**
 * Prompt share codes: JSON payload -> UTF-8 base64url with a fixed prefix and size bounds.
 * Decoding rejects malformed, oversized or foreign payloads with explicit error codes.
 */
import { PROMPT_OPTIMIZER_LIMITS } from './types'

export const PROMPT_SHARE_CODE_PREFIX = 'po1.'
export const PROMPT_SHARE_CODE_MAX_CHARS = 24000

export interface PromptSharePayload {
  kind: 'prompt' | 'favorite' | 'template'
  title: string
  content: string
  description?: string
  tags?: string[]
  systemPrompt?: string
  modelLabel?: string
  templateType?: string
}

export function encodePromptShare(payload: PromptSharePayload): string {
  const json = JSON.stringify({ v: 1, ...payload })
  const bytes = new TextEncoder().encode(json)
  if (bytes.length > PROMPT_OPTIMIZER_LIMITS.promptMaxChars * 4) throw new Error('share_code_too_large')
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const base64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${PROMPT_SHARE_CODE_PREFIX}${base64}`
}

export function decodePromptShare(code: string): PromptSharePayload {
  const trimmed = code.trim()
  if (trimmed.length > PROMPT_SHARE_CODE_MAX_CHARS) throw new Error('share_code_too_large')
  if (!trimmed.startsWith(PROMPT_SHARE_CODE_PREFIX)) throw new Error('share_code_invalid')
  const body = trimmed.slice(PROMPT_SHARE_CODE_PREFIX.length)
  if (!body || !/^[A-Za-z0-9_-]+$/.test(body)) throw new Error('share_code_invalid')
  try {
    const padded = body.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (body.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Partial<PromptSharePayload> & { v?: number }
    if (value.v !== 1 || typeof value.title !== 'string' || typeof value.content !== 'string' || !value.content) {
      throw new Error('share_code_invalid')
    }
    if (value.content.length > PROMPT_OPTIMIZER_LIMITS.promptMaxChars) throw new Error('share_code_too_large')
    return {
      kind: value.kind === 'favorite' || value.kind === 'template' ? value.kind : 'prompt',
      title: value.title.slice(0, 200),
      content: value.content,
      description: typeof value.description === 'string' ? value.description.slice(0, 4000) : '',
      tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 30) : [],
      systemPrompt: typeof value.systemPrompt === 'string' ? value.systemPrompt : undefined,
      modelLabel: typeof value.modelLabel === 'string' ? value.modelLabel : undefined,
      templateType: typeof (value as { templateType?: unknown }).templateType === 'string' ? (value as { templateType: string }).templateType.slice(0, 80) : undefined,
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'share_code_too_large') throw error
    throw new Error('share_code_invalid')
  }
}