import type { AppLocale } from '@shared/types'
import { EN_US_IMGBED_HELP } from '@shared/locales/en-US-imgbed-help'
import { ZH_CN_IMGBED_HELP } from '@shared/locales/zh-CN-imgbed-help'
import { HELP_ROOT } from './routes'

export type HelpLocale = AppLocale

export interface HelpTopic {
  readonly slug: string
  readonly title: Record<HelpLocale, string>
  readonly summary: Record<HelpLocale, string>
  readonly keywords: readonly string[]
  readonly markdown: Record<HelpLocale, string>
  readonly related: readonly string[]
  readonly entry: 'header'
}

const TOPIC_META = [
  {
    "slug": "quickstart",
    "related": [
      "web-upload",
      "public-gallery",
      "tokens"
    ],
    "entry": "header"
  },
  {
    "slug": "public-gallery",
    "related": [
      "quickstart",
      "web-upload",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "web-upload",
    "related": [
      "quickstart",
      "troubleshooting",
      "custom-api"
    ],
    "entry": "header"
  },
  {
    "slug": "picgo",
    "related": [
      "sharex",
      "custom-api",
      "tokens",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "sharex",
    "related": [
      "picgo",
      "custom-api",
      "tokens",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "tokens",
    "related": [
      "custom-api",
      "picgo",
      "sharex",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "custom-api",
    "related": [
      "tokens",
      "picgo",
      "sharex",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "obsidian",
    "related": [
      "picgo",
      "custom-api",
      "tokens",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "troubleshooting",
    "related": [
      "quickstart",
      "web-upload",
      "tokens",
      "public-gallery"
    ],
    "entry": "header"
  },
  {
    "slug": "processing",
    "related": [
      "web-upload",
      "channels",
      "guest-upload",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "channels",
    "related": [
      "processing",
      "web-upload",
      "backup-restore",
      "webdav",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "library",
    "related": [
      "library-cards",
      "tags",
      "bulk-actions",
      "public-gallery",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "library-cards",
    "related": [
      "library",
      "tags",
      "file-share",
      "keyboard-shortcuts",
      "albums",
      "public-gallery"
    ],
    "entry": "header"
  },
  {
    "slug": "tags",
    "related": [
      "library",
      "library-cards",
      "bulk-actions",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "bulk-actions",
    "related": [
      "library",
      "tags",
      "trash",
      "albums",
      "public-gallery"
    ],
    "entry": "header"
  },
  {
    "slug": "keyboard-shortcuts",
    "related": [
      "library-cards",
      "library",
      "web-upload",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "trash",
    "related": [
      "library",
      "bulk-actions",
      "backup-restore",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "albums",
    "related": [
      "library",
      "file-share",
      "public-gallery",
      "trash"
    ],
    "entry": "header"
  },
  {
    "slug": "file-share",
    "related": [
      "albums",
      "public-gallery",
      "library-cards",
      "tokens",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "random-api",
    "related": [
      "public-gallery",
      "processing",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "guest-upload",
    "related": [
      "web-upload",
      "processing",
      "public-gallery",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "stats",
    "related": [
      "library",
      "public-gallery",
      "file-share",
      "backup-restore"
    ],
    "entry": "header"
  },
  {
    "slug": "backup-restore",
    "related": [
      "channels",
      "trash",
      "stats",
      "tokens",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "webdav",
    "related": [
      "channels",
      "client-compatibility",
      "library",
      "troubleshooting"
    ],
    "entry": "header"
  },
  {
    "slug": "client-compatibility",
    "related": [
      "picgo",
      "sharex",
      "obsidian",
      "typora-mweb-vscode",
      "webdav",
      "custom-api",
      "tokens"
    ],
    "entry": "header"
  },
  {
    "slug": "typora-mweb-vscode",
    "related": [
      "client-compatibility",
      "picgo",
      "webdav",
      "custom-api",
      "tokens",
      "troubleshooting"
    ],
    "entry": "header"
  }
] as const

const HELP_CONTENT = {
  'en-US': EN_US_IMGBED_HELP,
  'zh-CN': ZH_CN_IMGBED_HELP,
} as const

export const HELP_TOPICS: readonly HelpTopic[] = TOPIC_META.map((meta) => ({
  slug: meta.slug,
  title: { 'en-US': HELP_CONTENT['en-US'][`help.${meta.slug}`].title, 'zh-CN': HELP_CONTENT['zh-CN'][`help.${meta.slug}`].title },
  summary: { 'en-US': HELP_CONTENT['en-US'][`help.${meta.slug}`].summary, 'zh-CN': HELP_CONTENT['zh-CN'][`help.${meta.slug}`].summary },
  keywords: [...new Set([...HELP_CONTENT['en-US'][`help.${meta.slug}`].keywords, ...HELP_CONTENT['zh-CN'][`help.${meta.slug}`].keywords])],
  markdown: { 'en-US': HELP_CONTENT['en-US'][`help.${meta.slug}`].markdown, 'zh-CN': HELP_CONTENT['zh-CN'][`help.${meta.slug}`].markdown },
  related: meta.related,
  entry: meta.entry,
}))

export function topicPath(slug: string): string {
  return `${HELP_ROOT}/${slug}`
}

export function getHelpTopic(slug: string | null): HelpTopic | undefined {
  return slug ? HELP_TOPICS.find((topic) => topic.slug === slug) : undefined
}

export function searchHelpTopics(query: string): readonly HelpTopic[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return HELP_TOPICS
  return HELP_TOPICS.map((topic) => {
    const title = `${topic.title['en-US']} ${topic.title['zh-CN']}`.toLocaleLowerCase()
    const body = `${topic.summary['en-US']} ${topic.summary['zh-CN']} ${topic.markdown['en-US']} ${topic.markdown['zh-CN']} ${topic.keywords.join(' ')}`.toLocaleLowerCase()
    const matched = words.filter((word) => title.includes(word) || body.includes(word)).length
    return { topic, matched, titleMatch: words.some((word) => title.includes(word)) }
  }).filter((item) => item.matched === words.length)
    .sort((left, right) => Number(right.titleMatch) - Number(left.titleMatch))
    .map((item) => item.topic)
}
