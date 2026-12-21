import { xgetPathPrefix } from '@shared/development/xget/catalog'
import type { PlatformGuide } from './platform-guides-types'
import { PLATFORM_GUIDES_PART1 } from './platform-guides-data-1'
import { PLATFORM_GUIDES_PART2 } from './platform-guides-data-2'
import { PLATFORM_GUIDES_PART3 } from './platform-guides-data-3'

export type { GuideCommand, GuideSection, PlatformGuide } from './platform-guides-types'

const SPECIFIC: Record<string, PlatformGuide> = {
  ...PLATFORM_GUIDES_PART1,
  ...PLATFORM_GUIDES_PART2,
  ...PLATFORM_GUIDES_PART3,
}

/**
 * Providers whose endpoint or auth header is not the OpenAI-compatible default. They still use the
 * same `/ip/<provider>` prefix, but a Bearer + chat/completions template would be wrong for them.
 */
const AI_GUIDE_OVERRIDES: Record<
  string,
  { path: string; auth: string; payload: string }
> = {
  vertexai: {
    path: 'v1/projects/<project>/locations/<region>/publishers/google/models/<model>:generateContent',
    auth: 'Authorization: Bearer $GOOGLE_ACCESS_TOKEN',
    payload: '{"contents":[{"parts":[{"text":"hello"}]}]}',
  },
  cohere: {
    path: 'v1/chat',
    auth: 'Authorization: Bearer $COHERE_API_KEY',
    payload: '{"model":"<model>","messages":[{"role":"user","content":"hi"}]}',
  },
  huggingface: {
    path: 'hf-inference/models/<model>',
    auth: 'Authorization: Bearer $HF_TOKEN',
    payload: '{"inputs":"hello"}',
  },
  replicate: {
    path: 'v1/predictions',
    auth: 'Authorization: Bearer $REPLICATE_API_TOKEN',
    payload: '{"version":"<version>","input":{}}',
  },
  jina: {
    path: 'v1/embeddings',
    auth: 'Authorization: Bearer $JINA_API_KEY',
    payload: '{"model":"<model>","input":["hello"]}',
  },
  voyageai: {
    path: 'v1/embeddings',
    auth: 'Authorization: Bearer $VOYAGE_API_KEY',
    payload: '{"model":"<model>","input":["hello"]}',
  },
  falai: {
    path: '<model>',
    auth: 'Authorization: Key $FAL_KEY',
    payload: '{"prompt":"hello"}',
  },
  openrouter: {
    path: 'api/v1/chat/completions',
    auth: 'Authorization: Bearer $OPENROUTER_API_KEY',
    payload: '{"model":"<model>","messages":[{"role":"user","content":"hi"}]}',
  },
  perplexity: {
    path: 'chat/completions',
    auth: 'Authorization: Bearer $PERPLEXITY_API_KEY',
    payload: '{"model":"<model>","messages":[{"role":"user","content":"hi"}]}',
  },
  githubmodels: {
    path: 'chat/completions',
    auth: 'Authorization: Bearer $GITHUB_TOKEN',
    payload: '{"model":"<model>","messages":[{"role":"user","content":"hi"}]}',
  },
}

function categoryGuide(key: string): PlatformGuide {
  if (key.startsWith('cr-')) {
    const registry = key.slice(3)
    return {
      summaryKey: 'development.xget.guide.category.registry.summary',
      format: `{proxy}/cr/${registry}/v2/<repo>/manifests/<tag>`,
      sections: [
        {
          titleKey: 'development.xget.guide.category.registry.s0.title',
          commands: [
            {
              cmd:
                `curl -L "{proxy}/cr/${registry}/v2/<repo>/manifests/<tag>" \\\n` +
                `  -H "Accept: application/vnd.oci.image.manifest.v1+json"`,
            },
          ],
          noteKey: 'development.xget.guide.category.registry.s0.note',
        },
        {
          titleKey: 'development.xget.guide.category.registry.s1.title',
          commands: [
            {
              cmd:
                `# Docker clients call /v2/ at the site root.\n` +
                `# This instance is mounted at /api/development/xget, so docker pull cannot reach it.`,
            },
          ],
          noteKey: 'development.xget.guide.category.registry.s1.note',
        },
      ],
    }
  }
  if (key.startsWith('ip-')) {
    const endpoint = key.slice(3)
    const override = AI_GUIDE_OVERRIDES[endpoint]
    const path = override?.path ?? '<api-path>'
    const auth = override?.auth ?? 'Authorization: Bearer $API_KEY'
    const payload =
      override?.payload ?? '{"model":"<model>","messages":[{"role":"user","content":"hi"}]}'
    return {
      summaryKey: 'development.xget.guide.category.ai.summary',
      format: `{proxy}/ip/${endpoint}/<api-path>`,
      sections: [
        {
          titleKey: 'development.xget.guide.category.ai.s0.title',
          commands: [{ cmd: `base_url = "{proxy}/ip/${endpoint}"` }],
        },
        {
          titleKey: 'development.xget.guide.category.ai.s1.title',
          commands: [
            {
              cmd:
                `curl -s "{proxy}/ip/${endpoint}/${path}" \\\n` +
                `  -H "${auth}" \\\n` +
                `  -H "Content-Type: application/json" \\\n` +
                `  -d '${payload}'`,
            },
          ],
          noteKey: 'development.xget.guide.category.ai.s1.note',
        },
      ],
    }
  }
  const prefix = key.replace(/-/g, '/')
  return {
    summaryKey: 'development.xget.guide.category.generic.summary',
    format: `{proxy}/${prefix}/<path>`,
    sections: [
      {
        titleKey: 'development.xget.guide.category.generic.s0.title',
        commands: [{ cmd: `https://<host>/<path>\n-> {proxy}/${prefix}/<path>` }],
      },
      {
        titleKey: 'development.xget.guide.category.generic.s1.title',
        commands: [
          { labelKey: 'development.xget.guide.category.generic.s1.c0.label', cmd: `wget -c "{proxy}/${prefix}<original-path>"` },
          { labelKey: 'development.xget.guide.category.generic.s1.c1.label', cmd: `curl -L -O "{proxy}/${prefix}<original-path>"` },
          { labelKey: 'development.xget.guide.category.generic.s1.c2.label', cmd: `aria2c -x 16 -s 16 "{proxy}/${prefix}<original-path>"` },
        ],
      },
    ],
  }
}

const GUIDE_ALIASES: Record<string, string> = {
  'homebrew-api': 'homebrew',
  'homebrew-bottles': 'homebrew',
  'pypi-files': 'pypi',
  'conda-community': 'conda',
}

export function getPlatformGuide(key: string, _name: string): PlatformGuide {
  const specific = SPECIFIC[key]
  if (specific) return specific
  const alias = GUIDE_ALIASES[key]
  const aliased = alias ? SPECIFIC[alias] : undefined
  if (aliased) return { ...aliased, format: `{proxy}/${xgetPathPrefix(key)}/<path>` }
  return categoryGuide(key)
}

function proxyHostname(proxyBase: string): string {
  return new URL(proxyBase).host
}

export function renderGuideCommand(command: string, proxyBase: string): string {
  const base = proxyBase.replace(/\/+$/, '')
  const hostname = proxyHostname(base)
  return command.split('{proxyHostname}').join(hostname).split('{proxy}').join(base)
}
