import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { HELP_ROOT, helpSlugFromPath, isImgbedHelpPath, isImgbedPublicPath } from '../src/client/features/imgbed/help/routes'
import { HELP_TOPICS, getHelpTopic, searchHelpTopics, topicPath } from '../src/client/features/imgbed/help/topics'

const REQUIRED_SLUGS = [
  'quickstart', 'public-gallery', 'web-upload', 'picgo', 'sharex', 'tokens', 'custom-api', 'obsidian', 'troubleshooting',
  'processing', 'channels', 'library', 'library-cards', 'tags', 'bulk-actions', 'keyboard-shortcuts', 'trash',
  'albums', 'file-share', 'random-api', 'guest-upload', 'stats', 'backup-restore', 'webdav',
  'client-compatibility', 'typora-mweb-vscode',
]

const REQUIRED_HEADINGS = {
  'zh-CN': ['## 操作步骤', '## 配置示例', '## 限制与安全', '## 常见问题'],
  'en-US': ['## Steps', '## Example', '## Limits and security', '## Troubleshooting'],
} as const

const ACCEPTANCE_QUERIES = [
  ['ShareX', 'sharex'],
  ['Obsidian', 'obsidian'],
  ['公开画廊', 'public-gallery'],
  ['Token', 'tokens'],
  ['图片处理', 'processing'],
  ['存储渠道', 'channels'],
  ['文件库', 'library'],
  ['文件卡片', 'library-cards'],
  ['彩色标签', 'tags'],
  ['批量操作', 'bulk-actions'],
  ['快捷键', 'keyboard-shortcuts'],
  ['回收站', 'trash'],
  ['相册', 'albums'],
  ['文件分享', 'file-share'],
  ['随机图', 'random-api'],
  ['访客上传', 'guest-upload'],
  ['流量统计', 'stats'],
  ['备份恢复', 'backup-restore'],
  ['WebDAV', 'webdav'],
  ['兼容矩阵', 'client-compatibility'],
  ['Typora', 'typora-mweb-vscode'],
] as const

describe('imgbed help topics registry', () => {
  it('ships the H-01 and H-02 slugs once each', () => {
    expect(HELP_TOPICS).toHaveLength(26)
    expect(HELP_TOPICS.map((topic) => topic.slug)).toEqual(REQUIRED_SLUGS)
    expect(new Set(HELP_TOPICS.map((topic) => topic.slug)).size).toBe(HELP_TOPICS.length)
  })

  it.each(HELP_TOPICS)('$slug has bilingual, structured content and valid related links', (topic) => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      expect(topic.title[locale].trim()).not.toBe('')
      expect(topic.summary[locale].trim()).not.toBe('')
      for (const heading of REQUIRED_HEADINGS[locale]) expect(topic.markdown[locale]).toContain(heading)
      expect(topic.markdown[locale]).toContain('| --- |')
    }
    expect(topic.keywords.length).toBeGreaterThan(0)
    expect(topic.entry).toBe('header')
    expect(topic.related.length).toBeGreaterThan(0)
    for (const slug of topic.related) {
      expect(getHelpTopic(slug), `${topic.slug} links to missing ${slug}`).toBeDefined()
      expect(slug).not.toBe(topic.slug)
    }
  })

  it.each(ACCEPTANCE_QUERIES)('matches %s to %s', (query, slug) => {
    expect(searchHelpTopics(query)[0]?.slug).toBe(slug)
  })

  it('uses ordinary deep links and returns no results for unknown terms', () => {
    expect(searchHelpTopics('no-such-help-term')).toEqual([])
    expect(topicPath('sharex')).toBe(`${HELP_ROOT}/sharex`)
  })
})

describe('imgbed help routing and offline shell', () => {
  it.each(['/imgbed/help', '/imgbed/help/', '/imgbed/help/sharex', '/imgbed/help/sharex/'])('accepts public help route %s', (path) => {
    expect(isImgbedHelpPath(path)).toBe(true)
    expect(isImgbedPublicPath(path)).toBe(true)
  })

  it('does not expose the private image hosting application through the help matcher', () => {
    expect(isImgbedHelpPath('/imgbed/settings')).toBe(false)
    expect(isImgbedPublicPath('/imgbed/settings')).toBe(false)
    expect(isImgbedHelpPath('/imgbed/helpful')).toBe(false)
    expect(helpSlugFromPath('/imgbed/help')).toBeNull()
    expect(helpSlugFromPath('/imgbed/help/sharex/')).toBe('sharex')
    expect(helpSlugFromPath('/imgbed/settings')).toBeUndefined()
  })

  it('keeps the public help route out of account boot and loads the help app as a shell module', () => {
    const app = readFileSync(resolve('src/client/App.tsx'), 'utf8')
    expect(app).toContain('isImgbedPublicPath(location.pathname)')
    expect(app).toContain('isImgbedHelpPath(location.pathname)')
    expect(app).toMatch(/if \(imgbedHelp\)[\s\S]*?<HelpApp \/>[\s\S]*?if \(imgbedPublic\)/)
    const pwa = readFileSync(resolve('pwa.config.ts'), 'utf8')
    const core = pwa.match(/const CORE_LAZY_MODULES = \[([\s\S]*?)\]/)?.[1] ?? ''
    expect(core).toContain("'/src/client/features/imgbed/help/HelpApp.tsx'")
  })
})
