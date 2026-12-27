/** Appearance, editor, preview and property settings contracts. */
import type { CoverPosition, CoverShape } from './property-decorations'
export type ThemePref = 'light' | 'dark' | 'system'

export type AppLocale = 'zh-CN' | 'en-US'

export type AccentName = 'cinnabar' | 'indigo' | 'celadon' | 'amber' | 'terracotta' | 'wisteria' | 'graphite' | 'custom'

export type BackgroundName = 'paper' | 'white'

export type UiDensity = 'comfortable' | 'compact'

export type ProseFont = 'sans' | 'serif'

export type ProseWidth = 'narrow' | 'normal' | 'wide' | 'full'

export type EditorLayout = 'live' | 'split' | 'preview'

export type BackupSchedule = 'off' | 'hourly' | 'sixHourly' | 'daily' | 'weekly' | 'monthly' | 'yearly'

export interface AppearanceSettings {
  language: AppLocale
  theme: ThemePref
  accent: AccentName
  /**
   * The colour behind `accent: 'custom'`, as `#rrggbb`.
   *
   * Only the *name* is an enum, so the picked colour has nowhere to live without this: a reader who chose
   * their own accent on one device would get the default back on the next.
   */
  accentColor: string
  background: BackgroundName
  density: UiDensity
  proseFont: ProseFont
  proseSize: number
  proseWidth: ProseWidth
  proseLineHeight: number
}

export interface EditorSettings {
  fontSize: number
  fontFamily: 'mono' | 'sans'
  lineNumbers: boolean
  typewriter: boolean
  focusMode: boolean
  spellcheck: boolean
  showToolbar: boolean
  livePreview: boolean
  tabSize: number
  autoSaveDelay: number
  codeFormatKeywordCase: CodeFormatKeywordCase
  emojiToolbarButton: boolean
  emojiInsertFormat: EmojiInsertFormat
  emojiSkinTone: SkinTone
  linkEditor: boolean
  linkEditorTrigger: LinkEditorTrigger
  linkEditorModifier: LinkEditorModifier
  linkEditorSuggest: boolean
  linkEditorValidate: boolean
  linkEditorSyncAlias: boolean
  linkEditorAliasMode: LinkEditorAliasMode
  linkEditorAliasSeparator: string
  linkEditorKeepsText: boolean
  linkEditorEmbedToggle: boolean
  linkEditorPadNew: boolean
  linkEditorQuickSelect: boolean
  pasteLink: boolean
  pasteLinkReverse: boolean
  pasteLinkNothing: PasteLinkNothing
  pasteLinkImageEmbed: boolean
  pasteLinkBareAddress: boolean
  pasteLinkInternalNote: boolean
  pasteLinkRetarget: boolean
  noteLinkPathFormat: NoteLinkPathFormat
  noteLinkShape: NoteLinkShape
  outliner: boolean
  outlinerEnter: boolean
  outlinerShiftEnter: boolean
  outlinerTab: boolean
  outlinerCursor: OutlinerCursorStick
  outlinerSelectAll: boolean
  outlinerMoveKeys: boolean
  outlinerFoldKeys: boolean
  outlinerGuides: boolean
  outlinerGuideClick: OutlinerGuideClick
  outlinerDrag: boolean
  dragger: boolean
  draggerHandles: DraggerHandleVisibility
  draggerHandleIcon: DraggerHandleIcon
  draggerHandleGlyph: string
  draggerHandleSize: number
  draggerHandleOffset: number
  draggerHandleSide: DraggerGutterSide
  draggerHandleColorMode: DraggerColorMode
  draggerHandleColor: string
  draggerIndicatorColorMode: DraggerColorMode
  draggerIndicatorColor: string
  draggerMultiSelect: boolean
  draggerMultiSelectMs: number
  draggerMobileArmMs: number
  draggerAutoScroll: boolean
  draggerAutoScrollEdge: number
  draggerAutoScrollSpeed: number
  draggerHighlight: boolean
  draggerSelectionStyle: DraggerSelectionStyle
  draggerMobileTextDrag: boolean
  draggerExitDragModeAfterDrop: boolean
  draggerDragModeButton: boolean
  draggerMoveKeys: boolean
  draggerMenuOrders: DraggerMenuOrders
  draggerBlockStyles: DraggerBlockStyle[]
}

/** When the block handle shows itself: on the hovered block, on every block, or never. */
export type DraggerHandleVisibility = 'hover' | 'always' | 'hidden'

/** The handle's drawn shape. `custom` renders `draggerHandleGlyph` instead of a built-in. */
export type DraggerHandleIcon = 'dot' | 'grip-dots' | 'grip-lines' | 'square' | 'custom'

/** Which side of the text the handle sits on. */
export type DraggerGutterSide = 'left' | 'right'

/** Theme follows the account's accent; custom uses the stored hex color. */
export type DraggerColorMode = 'theme' | 'custom'

/** How the block being dragged, and a list drop area, are painted. */
export type DraggerSelectionStyle = 'outline' | 'subtle' | 'filled'

/** One entry of the handle's popup menu, in the order the reader wants them. */
export type DraggerMenuRootItemId =
  | 'paragraph'
  | 'heading'
  | 'list'
  | 'quote'
  | 'callout'
  | 'code-block'
  | 'math-block'
  | 'custom'

/** The four submenus' rows: heading levels, list marker kinds, callout flavors, saved styles. */
export type DraggerMenuGroupId = 'heading' | 'list' | 'callout' | 'custom'

export interface DraggerMenuOrders {
  root: DraggerMenuRootItemId[]
  heading: string[]
  list: string[]
  callout: string[]
  custom: string[]
}

/**
 * A block style the reader defined: the markdown the menu writes, and the copy the menu shows.
 *
 * `template` holds the block's text as `${content}` and may name other tokens that `variables`
 * fills in; `linePrefix` is put in front of every line of the content, which is what makes a
 * callout's `> ` run down the block instead of only its first line.
 */
export interface DraggerBlockStyle {
  id: string
  label: string
  /** A glyph the menu shows before the label — emoji or short text, never markup. */
  icon: string
  template: string
  linePrefix?: string
  variables?: Record<string, string>
}

/** What a paste does when the author selected nothing: the plain paste, the word under the caret, an
 * empty `[](url)` with the caret waiting inside the brackets, or the bare `<url>` autolink. */
export type PasteLinkNothing = 'plain' | 'word' | 'inline' | 'bare'

/** How much of a note's vault path a newly written link spells out. */
export type NoteLinkPathFormat = 'shortest' | 'relative' | 'fullPath'

/** Which syntax newly written internal links use. */
export type NoteLinkShape = 'wiki' | 'markdown'

export type OutlinerCursorStick = 'never' | 'bullet' | 'bullet-and-checkbox'

export type OutlinerGuideClick = 'none' | 'fold'

/** Which gesture opens the inline link editor over a link. */
export type LinkEditorTrigger = 'click' | 'double-click'

/** The key that has to be held for that gesture to open the editor. */
export type LinkEditorModifier = 'none' | 'ctrl' | 'alt' | 'shift'

/** How a picked heading names itself in the display-text field. */
export type LinkEditorAliasMode = 'heading' | 'note-then-heading' | 'heading-then-note'

export type CodeFormatKeywordCase = 'upper' | 'lower' | 'keep'

/** 0 draws the glyph as the set ships it; 1-5 are the Fitzpatrick modifiers, light to dark. */
export type SkinTone = 0 | 1 | 2 | 3 | 4 | 5

/** What picking an emoji writes: the glyph itself, or the `:code:` that stands for it. */
export type EmojiInsertFormat = 'native' | 'shortcode'

export type PinnedWindowSizeName = 'small' | 'medium' | 'large' | 'custom'

export type OutlineModeName = 'sidebar' | 'floating-always' | 'floating-hover' | 'floating-circle'

export type OutlineAutoExpandName = 'off' | 'ancestors'

export type OutlineTextDirectionName = 'system' | 'text'

export interface PreviewSettings {
  layout: EditorLayout
  syncScroll: boolean
  showToc: boolean
  outlineMode: OutlineModeName
  outlineDefaultLevel: number
  outlineShowProgress: boolean
  outlineAutoExpand: OutlineAutoExpandName
  outlineTooltipSide: 'left' | 'right'
  outlineTruncateLength: number
  outlineMarkdownLabels: boolean
  outlineHoverPeek: boolean
  outlineTextDirection: OutlineTextDirectionName
  outlineShowReadingTime: boolean
  outlineReadingSpeed: number
  outlineDragEdits: boolean
  outlineKeepSearch: boolean
  outlineLocateByCursor: boolean
  /** Right-click (or a long press) opens the note's own menu instead of the browser's. */
  contextMenu: boolean
  /** The clipboard and history strip above the menu's rows. */
  contextMenuToolbar: boolean
  /** The filter box that narrows the menu to what the query matches. */
  contextMenuSearch: boolean
  math: boolean
  mermaid: boolean
  chart: boolean
  emojiShortcodes: boolean
  codeBlockCollapse: boolean
  codeBlockCollapseLines: number
  remoteImages: 'allow' | 'click'
  codeFormatButton: boolean
  /**
   * Which face a a json fence block opens with. The block can still be switched per fence with `view=`, and
   * this only says what a block that does not say for itself shows.
   */
  jsonView: 'source' | 'tree' | 'map'
  /** How deep the structure and mind-map faces arrive folded; 0 folds everything below the root. */
  jsonFold: number
  /** Whether those faces may write back into the note, or only read it. */
  jsonEditable: boolean
  /** Accept the shapes `JSON.parse` refuses — comments, trailing commas, unquoted keys — and say so. */
  jsonTolerant: boolean
  tableBubbleMenu: boolean
  /** The settings bar and drag handles on a `::: media` layout block. */
  mediaToolbar: boolean
  /** Pictures dropped or pasted together are bundled into one layout block. */
  mediaAutoBundle: boolean
  /** A bundled block starts floated, so the note's text runs beside it. */
  mediaAutoBundleWrap: boolean
  linkHover: boolean
  /** Plain links, bare addresses and pictures get a preview card of their own. */
  linkHoverLinks: boolean
  linkHoverDelayMs: number
  linkPreviewLength: number
  pinnedWindowSize: PinnedWindowSizeName
  pinnedWindowWidth: number
  pinnedWindowHeight: number
  /** Whether a show opens with the slide list already beside it. The room still
   * decides the ceiling: a phone never gets one it has no space for. */
  presentationSlideList: boolean
  /** Whether a chart plays its entrance on the projector, or arrives drawn. */
  presentationChartAnimation: boolean
  /** Whether the controls and the list fade out while the presenter is idle. */
  presentationAutoHideChrome: boolean
}

export interface PropertyColorChoice {
  pill?: string | null
  text?: string | null
}

export interface PropertyProgressChoice {
  max?: number | null
  maxProperty?: string | null
  variant?: 'bar' | 'circle'
}

export interface PropertyFormatChoice {
  template?: string | null
  markdown?: boolean
}

export type PropertyQuickSearchKey = 'off' | 'ctrl' | 'alt' | 'meta'

export interface PropertySettings {
  enabled: boolean
  showBanner: boolean
  showCover: boolean
  showIcon: boolean
  bannerProperty: string
  iconProperty: string
  coverProperties: string[]
  coverShapeProperty: string
  coverPositionProperty: string
  bannerPositionProperty: string
  coverShape: CoverShape
  coverPosition: CoverPosition
  coverWidth: number
  coverWidth2: number
  coverWidth3: number
  coverMaxHeight: number
  bannerHeight: number
  bannerFade: boolean
  bannerPosition: number
  iconSize: number
  iconInline: boolean
  coloredValues: boolean
  hideHeader: boolean
  hideAddButton: boolean
  hideWholeBlockWhenEmpty: boolean
  revealHidden: boolean
  hidden: string[]
  hiddenWhenEmpty: string[]
  hideAllEmpty: boolean
  colors: Record<string, Record<string, PropertyColorChoice>>
  useCustomDateFormats: boolean
  dateFormat: string
  dateTimeFormat: string
  relativeDateColors: boolean
  datePastColor: string | null
  datePresentColor: string | null
  dateFutureColor: string | null
  progress: Record<string, PropertyProgressChoice>
  formats: Record<string, PropertyFormatChoice>
  selectOptions: Record<string, string[]>
  quickSearchKey: PropertyQuickSearchKey
}
