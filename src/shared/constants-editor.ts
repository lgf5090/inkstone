/** Appearance, editor, preview and dragger option vocabularies. */
import type { AccentName, CodeFormatKeywordCase, DraggerColorMode, DraggerGutterSide, DraggerHandleIcon, DraggerHandleVisibility, DraggerMenuRootItemId, DraggerSelectionStyle, EmojiInsertFormat, LinkEditorAliasMode, LinkEditorModifier, LinkEditorTrigger, PasteLinkNothing, OutlinerCursorStick, OutlinerGuideClick, SidebarTab, ViewKind } from './types'
/**
 * Cover image types the shelf is willing to keep in the cloud, and the extension each gets in the R2 key.
 *
 * One list on both sides: the route refuses anything else, and the device does not offer it. A comic's
 * first frame can be a GIF or an AVIF, and those stay on the device rather than being silently re-labelled.
 */
export const READER_COVER_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

export const ACCENTS: { name: AccentName; swatch: string; foreground: string }[] = [
  { name: 'cinnabar', swatch: 'oklch(58% 0.15 31)', foreground: 'white' },
  { name: 'indigo', swatch: 'oklch(62% 0.16 252)', foreground: 'white' },
  { name: 'celadon', swatch: 'oklch(66% 0.13 150)', foreground: 'oklch(16% 0.008 265)' },
  { name: 'amber', swatch: 'oklch(76% 0.15 95)', foreground: 'oklch(16% 0.008 265)' },
  { name: 'terracotta', swatch: 'oklch(68% 0.1 205)', foreground: 'oklch(16% 0.008 265)' },
  { name: 'wisteria', swatch: 'oklch(62% 0.16 300)', foreground: 'white' },
  { name: 'graphite', swatch: 'oklch(55% 0.035 250)', foreground: 'white' },
  // The swatch a reader paints themselves; empty until they pick one, which is why it is last.
  { name: 'custom', swatch: '', foreground: 'white' },
]

export const PROSE_WIDTH_CH: Record<string, string> = {
  narrow: '58ch',
  normal: '72ch',
  wide: '88ch',
  full: '100%',
}

export const VIEW_KINDS: ViewKind[] = ['all', 'recent', 'starred', 'pinned', 'unfiled', 'untagged', 'archived', 'trash', 'folder', 'tag']

export const SIDEBAR_TABS: SidebarTab[] = ['library', 'tags', 'recent', 'graph', 'backlinks', 'outlinks', 'history', 'bookmarks']

export const PINNED_WINDOW_PRESETS: Record<'small' | 'medium' | 'large', { width: number, height: number }> = {
  small: { width: 340, height: 380 },
  medium: { width: 460, height: 520 },
  large: { width: 620, height: 680 },
}

export const PINNED_WINDOW_WIDTH_RANGE = [260, 1200] as const

export const PINNED_WINDOW_HEIGHT_RANGE = [140, 2000] as const

export const LINK_HOVER_DELAY_RANGE = [150, 1000] as const

export const LINK_EDITOR_ALIAS_SEPARATOR_MAX = 12

export const LINK_PREVIEW_LENGTH_RANGE = [300, 8000] as const

export const THEMES = ['light', 'dark', 'system'] as const

export const LANGUAGES = ['zh-CN', 'en-US'] as const

export const ACCENT_NAMES = ACCENTS.map((accent) => accent.name)

export const BACKGROUND_NAMES = ['paper', 'white'] as const

export const DENSITIES = ['comfortable', 'compact'] as const

export const PROSE_FONTS = ['sans', 'serif'] as const

export const PROSE_WIDTHS = ['narrow', 'normal', 'wide', 'full'] as const

export const EDITOR_FONTS = ['mono', 'sans'] as const

export const EDITOR_LAYOUTS = ['live', 'split', 'preview'] as const

export const PINNED_WINDOW_SIZES = ['small', 'medium', 'large', 'custom'] as const

export const OUTLINE_MODES = ['sidebar', 'floating-always', 'floating-hover', 'floating-circle'] as const

/**
 * The faces a ```json block can open with. Mirrored by `jsonViewName` in the client's code-options
 * module, which reads the same three words off a fence's `view=`; the settings merge and the fence are
 * the two places an author can say this, and they must not drift apart.
 */
export const JSON_VIEW_MODES = ['source', 'tree', 'map'] as const

export const REMOTE_IMAGE_MODES = ['allow', 'click'] as const

export const OUTLINE_AUTO_EXPANDS = ['off', 'ancestors'] as const

export const OUTLINE_TEXT_DIRECTIONS = ['system', 'text'] as const

export const OUTLINE_TOOLTIP_SIDES = ['left', 'right'] as const

export const CODE_FORMAT_KEYWORD_CASES: CodeFormatKeywordCase[] = ['upper', 'lower', 'keep']

export const EMOJI_INSERT_FORMATS: EmojiInsertFormat[] = ['native', 'shortcode']

export const LINK_EDITOR_TRIGGERS: LinkEditorTrigger[] = ['click', 'double-click']

export const LINK_EDITOR_MODIFIERS: LinkEditorModifier[] = ['none', 'ctrl', 'alt', 'shift']

export const LINK_EDITOR_ALIAS_MODES: LinkEditorAliasMode[] = ['heading', 'note-then-heading', 'heading-then-note']

export const PASTE_LINK_NOTTHINGS: PasteLinkNothing[] = ['plain', 'word', 'inline', 'bare']

export const OUTLINER_CURSOR_STICKS: OutlinerCursorStick[] = ['never', 'bullet', 'bullet-and-checkbox']

export const OUTLINER_GUIDE_CLICKS: OutlinerGuideClick[] = ['none', 'fold']

export const DRAGGER_HANDLE_VISIBILITIES: DraggerHandleVisibility[] = ['hover', 'always', 'hidden']

export const DRAGGER_HANDLE_ICONS: DraggerHandleIcon[] = ['dot', 'grip-dots', 'grip-lines', 'square', 'custom']

export const DRAGGER_GUTTER_SIDES: DraggerGutterSide[] = ['left', 'right']

export const DRAGGER_COLOR_MODES: DraggerColorMode[] = ['theme', 'custom']

export const DRAGGER_SELECTION_STYLES: DraggerSelectionStyle[] = ['outline', 'subtle', 'filled']

export const DRAGGER_MENU_ROOT_IDS: DraggerMenuRootItemId[] = [
  'paragraph', 'heading', 'list', 'quote', 'callout', 'code-block', 'math-block', 'custom',
]

export const DRAGGER_HEADING_ITEM_IDS = ['heading-1', 'heading-2', 'heading-3', 'heading-4', 'heading-5', 'heading-6']

export const DRAGGER_LIST_ITEM_IDS = ['list-unordered', 'list-ordered', 'list-task']

export const DRAGGER_CALLOUT_ITEM_IDS = ['callout-note', 'callout-tip', 'callout-warning']

export const DRAGGER_HANDLE_SIZE_RANGE = [12, 28] as const

export const DRAGGER_HANDLE_OFFSET_RANGE = [-80, 80] as const

export const DRAGGER_MOBILE_ARM_RANGE = [50, 800] as const

export const DRAGGER_MULTI_SELECT_RANGE = [50, 2000] as const

export const DRAGGER_AUTO_SCROLL_EDGE_RANGE = [20, 200] as const

export const DRAGGER_AUTO_SCROLL_SPEED_RANGE = [4, 60] as const

export const DRAGGER_HANDLE_GLYPH_MAX = 4

export const DRAGGER_BLOCK_STYLES_MAX = 24

export const DRAGGER_STYLE_LABEL_MAX = 40

export const DRAGGER_STYLE_ICON_MAX = 8

export const DRAGGER_STYLE_TEMPLATE_MAX = 400

export const DRAGGER_STYLE_PREFIX_MAX = 8

export const DRAGGER_STYLE_VARIABLES_MAX = 8

export const DRAGGER_STYLE_NAME_MAX = 24

export const DRAGGER_STYLE_VALUE_MAX = 120

export const DRAGGER_CONTENT_TOKEN = '${content}'

export const DRAGGER_STYLE_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/

export const DRAGGER_VARIABLE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

export const EMOJI_SKIN_TONE_MAX = 5
