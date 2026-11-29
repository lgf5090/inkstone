import type { AppLocale } from '@shared/types'

const COPY = {
  'zh-CN': {
    title: '图床帮助中心',
    home: '帮助中心',
    help: '帮助',
    intro: '查找上传、公开画廊、客户端与 API 的使用方法。此页面无需登录。',
    search: '搜索帮助',
    searchPlaceholder: '例如 ShareX、Obsidian、公开画廊、Token',
    submit: '搜索',
    clear: '清除搜索',
    results: (count: number) => `找到 ${count} 个主题`,
    empty: '没有匹配的主题，请尝试更短的关键词。',
    all: '全部主题',
    notFound: '找不到这个帮助主题',
    notFoundHint: '链接可能已更改。请返回帮助中心或使用搜索查找主题。',
    related: '相关主题',
    settings: '返回图床设置',
    publicGallery: '打开公开画廊',
  },
  'en-US': {
    title: 'Image hosting help',
    home: 'Help center',
    help: 'Help',
    intro: 'Find guides for uploading, the public gallery, clients and the API. No account is required.',
    search: 'Search help',
    searchPlaceholder: 'For example ShareX, Obsidian, public gallery, Token',
    submit: 'Search',
    clear: 'Clear search',
    results: (count: number) => `${count} topic${count === 1 ? '' : 's'} found`,
    empty: 'No matching topics. Try a shorter keyword.',
    all: 'All topics',
    notFound: 'Help topic not found',
    notFoundHint: 'The link may have changed. Return to the help center or search for a topic.',
    related: 'Related topics',
    settings: 'Back to image hosting settings',
    publicGallery: 'Open public gallery',
  },
} as const

export function helpCopy(locale: AppLocale) {
  return COPY[locale]
}
