import type { XgetPlatform } from '@shared/development/xget/catalog'
import type { MessageKey } from '@shared/locales/en-US'
import { shellSingleQuote } from './commands'

export interface PlatformSnippet {
  id: string
  labelKey: MessageKey
  command: string
}

const AI_BASE_ENV: Record<string, string> = {
  'ip-openai': 'OPENAI_BASE_URL',
  'ip-anthropic': 'ANTHROPIC_BASE_URL',
  'ip-cohere': 'COHERE_BASE_URL',
  'ip-mistralai': 'MISTRAL_BASE_URL',
  'ip-groq': 'GROQ_BASE_URL',
  'ip-openrouter': 'OPENROUTER_BASE_URL',
  'ip-together': 'TOGETHER_BASE_URL',
  'ip-perplexity': 'PERPLEXITY_BASE_URL',
}

/**
 * Copy-ready client snippets for platforms whose consumers configure a base URL rather than a
 * package registry command: OpenAI-compatible AI endpoints and the root Docker entry.
 */
export function buildPlatformSnippets(
  platform: XgetPlatform,
  proxyBase: string,
): PlatformSnippet[] {
  const base = proxyBase.replace(/\/+$/, '')
  const snippets: PlatformSnippet[] = []
  if (platform.key.startsWith('ip-')) {
    const suffix = platform.key.slice(3)
    const envName = AI_BASE_ENV[platform.key] ?? 'XGET_BASE_URL'
    const baseUrl = `${base}/${platform.key.replace(/-/g, '/')}/v1`
    snippets.push({
      id: 'ai-env',
      labelKey: 'development.xget.platforms.snippet_ai_env',
      command: `export ${envName}=${shellSingleQuote(baseUrl)}`,
    })
    if (platform.key === 'ip-openai' || platform.key === 'ip-openrouter') {
      snippets.push({
        id: 'ai-curl',
        labelKey: 'development.xget.platforms.snippet_ai_curl',
        command: `curl ${shellSingleQuote(`${baseUrl}/models`)} -H "Authorization: Bearer $${envName.replace(/_BASE_URL$/, '')}_API_KEY"`,
      })
    }
  }
  let origin = ''
  try {
    origin = new URL(base).origin
  } catch {
    origin = ''
  }
  if (platform.key === 'cr-docker' && origin) {
    snippets.push({
      id: 'docker-pull',
      labelKey: 'development.xget.platforms.snippet_docker_pull',
      command: `docker pull ${shellSingleQuote(`${origin.replace(/^https?:\/\//, '')}/library/nginx:latest`)}`,
    })
    snippets.push({
      id: 'docker-daemon',
      labelKey: 'development.xget.platforms.snippet_docker_daemon',
      command: `printf '%s\\n' ${shellSingleQuote(JSON.stringify({ 'registry-mirrors': [origin] }, null, 2))} | sudo tee /etc/docker/daemon.json`,
    })
  }
  return snippets
}