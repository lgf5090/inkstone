/** RSS reader option vocabularies and ranges. */
/** The choices the RSS panel offers, spelled once so the merge and the panel cannot drift. */
export const RSS_IMAGE_MODES = ['relay', 'direct', 'off'] as const

export const RSS_READING_FONTS = ['ui', 'serif', 'sans', 'songti', 'kaiti', 'fangsong', 'mono', 'custom'] as const

export const RSS_LIST_DENSITIES = ['comfortable', 'compact'] as const

export const RSS_READING_THEMES = ['auto', 'light', 'paper', 'sage', 'mist', 'dark', 'black'] as const

export const RSS_SORT_ORDERS = ['newest', 'oldest', 'source'] as const

export const RSS_LIST_WIDTH_RANGE = [220, 520] as const

export const RSS_DEFAULT_FILTERS = ['all', 'unread', 'starred'] as const

export const RSS_AI_LANGUAGES = ['source', 'interface'] as const

export const RSS_COLUMN_WIDTHS = [28, 36, 44] as const

export const RSS_FONT_SIZE_RANGE = [14, 32] as const

export const RSS_LINE_HEIGHT_RANGE = [1.4, 2.4] as const

export const RSS_REFRESH_INTERVALS = [0, 5, 15, 30, 60, 240, 720] as const
