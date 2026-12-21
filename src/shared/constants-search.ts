/** Search fuzziness, recency and weight constants. */
export const OMNISEARCH_FUZZINESS = ['0', '1', '2'] as const

export const OMNISEARCH_RECENCY = ['disabled', 'day', 'week', 'month'] as const

export const SEARCH_WEIGHT_RANGE = [1, 10] as const

export const SEARCH_PROPERTY_WEIGHT_RANGE = [0.1, 5] as const

export const SEARCH_CUSTOM_PROPERTIES_MAX = 12

export const SEARCH_DOWNRANKED_FOLDERS_MAX = 40

export const SEARCH_DISPLAY_TITLE_MAX = 60
