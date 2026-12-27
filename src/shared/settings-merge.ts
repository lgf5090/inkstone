/** Settings merge, patch and default-clone helpers. */
import type { SkinTone, TasksSettings, UserSettings } from './types'
import { NOTE_LINK_PATH_FORMATS, NOTE_LINK_SHAPES } from './note-link-format'
import { COVER_POSITIONS, COVER_SHAPES } from './property-decorations'
import { DEFAULT_LINTER_SETTINGS, normalizeLinterSettings } from './linter'
import { BACKUP_SCHEDULES } from './constants-backup'
import { LIMITS } from './constants-core'
import { ACCENT_NAMES, BACKGROUND_NAMES, CODE_FORMAT_KEYWORD_CASES, DENSITIES, DRAGGER_AUTO_SCROLL_EDGE_RANGE, DRAGGER_AUTO_SCROLL_SPEED_RANGE, DRAGGER_COLOR_MODES, DRAGGER_GUTTER_SIDES, DRAGGER_HANDLE_GLYPH_MAX, DRAGGER_HANDLE_ICONS, DRAGGER_HANDLE_OFFSET_RANGE, DRAGGER_HANDLE_SIZE_RANGE, DRAGGER_HANDLE_VISIBILITIES, DRAGGER_MOBILE_ARM_RANGE, DRAGGER_MULTI_SELECT_RANGE, DRAGGER_SELECTION_STYLES, EDITOR_FONTS, EDITOR_LAYOUTS, EMOJI_INSERT_FORMATS, EMOJI_SKIN_TONE_MAX, JSON_VIEW_MODES, LANGUAGES, LINK_EDITOR_ALIAS_MODES, LINK_EDITOR_ALIAS_SEPARATOR_MAX, LINK_EDITOR_MODIFIERS, LINK_EDITOR_TRIGGERS, LINK_HOVER_DELAY_RANGE, LINK_PREVIEW_LENGTH_RANGE, OUTLINER_CURSOR_STICKS, OUTLINER_GUIDE_CLICKS, OUTLINE_AUTO_EXPANDS, OUTLINE_MODES, OUTLINE_TEXT_DIRECTIONS, OUTLINE_TOOLTIP_SIDES, PASTE_LINK_NOTTHINGS, PINNED_WINDOW_HEIGHT_RANGE, PINNED_WINDOW_SIZES, PINNED_WINDOW_WIDTH_RANGE, PROSE_FONTS, PROSE_WIDTHS, REMOTE_IMAGE_MODES, THEMES } from './constants-editor'
import { NEW_NOTE_TEMPLATE_MAX_LENGTH, NOTES_TRASH_RETENTION_DAYS_MAX, NOTES_TRASH_RETENTION_DAYS_MIN, NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MAX, NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MIN, NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX, NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN } from './constants-notes'
import { PROPERTY_BANNER_HEIGHT_RANGE, PROPERTY_BUDGET_TOTAL, PROPERTY_COVER_NAMES_MAX, PROPERTY_COVER_WIDTH_RANGE, PROPERTY_DATE_PATTERN_MAX, PROPERTY_ICON_SIZE_RANGE, PROPERTY_LIST_MAX, PROPERTY_NAME_MAX, QUICK_SEARCH_KEYS, colorMap, formatMap, hexOrNull, optionsMap, progressMap, propertyNameList, taskFieldList, taskStatusList, trimmedText } from './constants-properties'
import { RSS_AI_LANGUAGES, RSS_COLUMN_WIDTHS, RSS_DEFAULT_FILTERS, RSS_FONT_SIZE_RANGE, RSS_IMAGE_MODES, RSS_LINE_HEIGHT_RANGE, RSS_LIST_DENSITIES, RSS_LIST_WIDTH_RANGE, RSS_READING_FONTS, RSS_READING_THEMES, RSS_SORT_ORDERS } from './constants-rss'
import { OMNISEARCH_FUZZINESS, OMNISEARCH_RECENCY, SEARCH_CUSTOM_PROPERTIES_MAX, SEARCH_DISPLAY_TITLE_MAX, SEARCH_DOWNRANKED_FOLDERS_MAX, SEARCH_PROPERTY_WEIGHT_RANGE, SEARCH_WEIGHT_RANGE } from './constants-search'
import { DEFAULT_TODO_FOCUS, DEFAULT_TODO_WORKDAY } from './constants-todo'
import { DEFAULT_SETTINGS } from './settings-defaults'
import { DURATION_FORMATS, SETTINGS_SECTIONS, draggerBlockStyles, draggerGlyph, draggerMenuOrders, halfStepInRange, normalizeTemplaterSettings, normalizeTodoTags, offlineNoteIds, projectBoardIds, projectNotificationSettings, projectPersonalViews, rssSavedViews, savedDataviewQueries, savedNoteSearches, savedTodoFilters, todoFocusSettings, todoGoal, todoRemindOffset, todoTemplates, todoWorkdaySettings, uniqueFolderPaths } from './settings-normalize'
import { accentColorValue, asRecord, booleanValue, enumValue, integerInRange, numberInRange } from './settings-coercion'
import type { SizeBudget } from './constants-properties'
export function mergeSettings(partial: unknown): UserSettings {
  const base = cloneDefaultSettings()
  const src = asRecord(partial)
  const appearance = asRecord(src.appearance)
  const editor = asRecord(src.editor)
  const preview = asRecord(src.preview)
  const properties = asRecord(src.properties)
  const backup = asRecord(src.backup)
  const emailBackup = asRecord(src.emailBackup)
  const sync = asRecord(src.sync)
  const notes = asRecord(src.notes)
  const search = asRecord(src.search)
  const dataview = asRecord(src.dataview)
  const rss = asRecord(src.rss)
  const todo = asRecord(src.todo)
  const project = asRecord(src.project)

  // the linter section is a nested record, so it is rebuilt from the reader's blob rather than
  // patched onto a default: an unknown rule or an oversized option has to be dropped, not stored
  base.linter = normalizeLinterSettings(src.linter)

  base.notes.todoTag = normalizeTodoTags(notes.todoTag)
  base.notes.newNoteTemplate = typeof notes.newNoteTemplate === 'string'
    ? notes.newNoteTemplate.slice(0, NEW_NOTE_TEMPLATE_MAX_LENGTH)
    : base.notes.newNoteTemplate
  base.notes.syncTitleToFrontMatter = booleanValue(notes.syncTitleToFrontMatter, base.notes.syncTitleToFrontMatter)
  base.notes.syncFrontMatterTitle = booleanValue(notes.syncFrontMatterTitle, base.notes.syncFrontMatterTitle)
  // A lock timeout of zero would lock the note before it could be read, and a very long one would
  // leave an unlocked note readable for a whole working day; the panel offers minutes, the reader
  // stores minutes, and the clamp is the one rule both obey.
  base.notes.lockTimeoutMinutes = integerInRange(notes.lockTimeoutMinutes, 1, 240, base.notes.lockTimeoutMinutes)
  base.notes.versionRetentionCount = integerInRange(
    notes.versionRetentionCount,
    1,
    LIMITS.versionsPerNoteMax,
    base.notes.versionRetentionCount,
  )
  // Zero is a deliberate "keep forever" choice; any other value has to sit in the supported window
  // so a typo like 3 or 9999 cannot silently shorten or extend a reader's recoverability.
  base.notes.trashRetentionDays = notes.trashRetentionDays === 0
    ? 0
    : integerInRange(notes.trashRetentionDays, NOTES_TRASH_RETENTION_DAYS_MIN, NOTES_TRASH_RETENTION_DAYS_MAX, base.notes.trashRetentionDays)
  base.notes.offlineNoteIds = offlineNoteIds(notes.offlineNoteIds)
  base.notes.offlineAttachmentQuotaMb = integerInRange(notes.offlineAttachmentQuotaMb, 10, 2048, base.notes.offlineAttachmentQuotaMb)
  base.notes.snapshotIntervalMinutes = integerInRange(
    notes.snapshotIntervalMinutes,
    NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MIN,
    NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MAX,
    base.notes.snapshotIntervalMinutes,
  )
  base.notes.snapshotRetentionDays = integerInRange(
    notes.snapshotRetentionDays,
    NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN,
    NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX,
    base.notes.snapshotRetentionDays,
  )
  base.todo.defaultRemind = todoRemindOffset(todo.defaultRemind)
  base.todo.dailyGoal = todoGoal(todo.dailyGoal)
  base.todo.weeklyGoal = todoGoal(todo.weeklyGoal)
  base.todo.savedFilters = savedTodoFilters(todo.savedFilters)
  base.todo.singleKeyShortcuts = booleanValue(todo.singleKeyShortcuts, DEFAULT_SETTINGS.todo.singleKeyShortcuts ?? true)
  base.todo.templates = todoTemplates(todo.templates)
  // Each subgroup is rebuilt from the stored blob rather than trusted as it arrived, and this is the
  // only place that says so: a key left out here reads back as its default no matter what the panel
  // wrote, with no error anywhere to say it happened.
  base.todo.focus = todoFocusSettings(todo.focus)
  base.todo.workday = todoWorkdaySettings(todo.workday)
  base.project.pinnedBoards = projectBoardIds(project.pinnedBoards)
  base.project.starredBoards = projectBoardIds(project.starredBoards)
  base.project.notifications = projectNotificationSettings(project.notifications)
  base.project.personalViews = projectPersonalViews(project.personalViews)
  base.project.capacityMinutesPerWeek = integerInRange(project.capacityMinutesPerWeek, 0, 10080, base.project.capacityMinutesPerWeek)

  base.appearance.theme = enumValue(appearance.theme, THEMES, base.appearance.theme)
  base.appearance.language = enumValue(
    appearance.language,
    LANGUAGES,
    base.appearance.language,
  )
  base.appearance.accent = enumValue(appearance.accent, ACCENT_NAMES, base.appearance.accent)
  base.appearance.accentColor = accentColorValue(appearance.accentColor, base.appearance.accentColor)
  base.appearance.background = enumValue(
    appearance.background,
    BACKGROUND_NAMES,
    base.appearance.background,
  )
  base.appearance.density = enumValue(
    appearance.density,
    DENSITIES,
    base.appearance.density,
  )
  base.appearance.proseFont = enumValue(
    appearance.proseFont,
    PROSE_FONTS,
    base.appearance.proseFont,
  )
  base.appearance.proseSize = integerInRange(
    appearance.proseSize,
    13,
    22,
    base.appearance.proseSize,
  )
  base.appearance.proseWidth = enumValue(
    appearance.proseWidth,
    PROSE_WIDTHS,
    base.appearance.proseWidth,
  )
  base.appearance.proseLineHeight = numberInRange(
    appearance.proseLineHeight,
    1.4,
    2.2,
    base.appearance.proseLineHeight,
  )

  base.editor.fontSize = integerInRange(editor.fontSize, 12, 22, base.editor.fontSize)
  base.editor.fontFamily = enumValue(editor.fontFamily, EDITOR_FONTS, base.editor.fontFamily)
  base.editor.lineNumbers = booleanValue(editor.lineNumbers, base.editor.lineNumbers)
  base.editor.typewriter = booleanValue(editor.typewriter, base.editor.typewriter)
  base.editor.focusMode = booleanValue(editor.focusMode, base.editor.focusMode)
  base.editor.spellcheck = booleanValue(editor.spellcheck, base.editor.spellcheck)
  base.editor.showToolbar = booleanValue(editor.showToolbar, base.editor.showToolbar)
  base.editor.livePreview = booleanValue(editor.livePreview, base.editor.livePreview)
  base.editor.tabSize = editor.tabSize === 4 ? 4 : editor.tabSize === 2 ? 2 : base.editor.tabSize
  base.editor.autoSaveDelay = integerInRange(
    editor.autoSaveDelay,
    200,
    3000,
    base.editor.autoSaveDelay,
  )
  base.editor.codeFormatKeywordCase = enumValue(
    editor.codeFormatKeywordCase,
    CODE_FORMAT_KEYWORD_CASES,
    base.editor.codeFormatKeywordCase,
  )
  base.editor.emojiToolbarButton = booleanValue(editor.emojiToolbarButton, base.editor.emojiToolbarButton)
  base.editor.emojiInsertFormat = enumValue(
    editor.emojiInsertFormat,
    EMOJI_INSERT_FORMATS,
    base.editor.emojiInsertFormat,
  )
  base.editor.emojiSkinTone = integerInRange(
    editor.emojiSkinTone,
    0,
    EMOJI_SKIN_TONE_MAX,
    base.editor.emojiSkinTone,
  ) as SkinTone
  base.editor.linkEditor = booleanValue(editor.linkEditor, base.editor.linkEditor)
  base.editor.linkEditorTrigger = enumValue(
    editor.linkEditorTrigger,
    LINK_EDITOR_TRIGGERS,
    base.editor.linkEditorTrigger,
  )
  base.editor.linkEditorModifier = enumValue(
    editor.linkEditorModifier,
    LINK_EDITOR_MODIFIERS,
    base.editor.linkEditorModifier,
  )
  base.editor.linkEditorSuggest = booleanValue(editor.linkEditorSuggest, base.editor.linkEditorSuggest)
  base.editor.linkEditorValidate = booleanValue(editor.linkEditorValidate, base.editor.linkEditorValidate)
  base.editor.linkEditorSyncAlias = booleanValue(editor.linkEditorSyncAlias, base.editor.linkEditorSyncAlias)
  base.editor.linkEditorAliasMode = enumValue(
    editor.linkEditorAliasMode,
    LINK_EDITOR_ALIAS_MODES,
    base.editor.linkEditorAliasMode,
  )
  base.editor.linkEditorAliasSeparator = typeof editor.linkEditorAliasSeparator === 'string'
    ? editor.linkEditorAliasSeparator.slice(0, LINK_EDITOR_ALIAS_SEPARATOR_MAX)
    : base.editor.linkEditorAliasSeparator
  base.editor.linkEditorKeepsText = booleanValue(editor.linkEditorKeepsText, base.editor.linkEditorKeepsText)
  base.editor.linkEditorEmbedToggle = booleanValue(editor.linkEditorEmbedToggle, base.editor.linkEditorEmbedToggle)
  base.editor.linkEditorPadNew = booleanValue(editor.linkEditorPadNew, base.editor.linkEditorPadNew)
  base.editor.linkEditorQuickSelect = booleanValue(editor.linkEditorQuickSelect, base.editor.linkEditorQuickSelect)
  base.editor.pasteLink = booleanValue(editor.pasteLink, base.editor.pasteLink)
  base.editor.pasteLinkReverse = booleanValue(editor.pasteLinkReverse, base.editor.pasteLinkReverse)
  base.editor.pasteLinkNothing = enumValue(
    editor.pasteLinkNothing,
    PASTE_LINK_NOTTHINGS,
    base.editor.pasteLinkNothing,
  )
  base.editor.pasteLinkImageEmbed = booleanValue(editor.pasteLinkImageEmbed, base.editor.pasteLinkImageEmbed)
  base.editor.pasteLinkBareAddress = booleanValue(editor.pasteLinkBareAddress, base.editor.pasteLinkBareAddress)
  base.editor.pasteLinkInternalNote = booleanValue(editor.pasteLinkInternalNote, base.editor.pasteLinkInternalNote)
  base.editor.pasteLinkRetarget = booleanValue(editor.pasteLinkRetarget, base.editor.pasteLinkRetarget)
  base.editor.noteLinkPathFormat = enumValue(
    editor.noteLinkPathFormat,
    NOTE_LINK_PATH_FORMATS,
    base.editor.noteLinkPathFormat,
  )
  base.editor.noteLinkShape = enumValue(
    editor.noteLinkShape,
    NOTE_LINK_SHAPES,
    base.editor.noteLinkShape,
  )
  base.editor.outliner = booleanValue(editor.outliner, base.editor.outliner)
  base.editor.outlinerEnter = booleanValue(editor.outlinerEnter, base.editor.outlinerEnter)
  base.editor.outlinerShiftEnter = booleanValue(editor.outlinerShiftEnter, base.editor.outlinerShiftEnter)
  base.editor.outlinerTab = booleanValue(editor.outlinerTab, base.editor.outlinerTab)
  base.editor.outlinerCursor = enumValue(editor.outlinerCursor, OUTLINER_CURSOR_STICKS, base.editor.outlinerCursor)
  base.editor.outlinerSelectAll = booleanValue(editor.outlinerSelectAll, base.editor.outlinerSelectAll)
  base.editor.outlinerMoveKeys = booleanValue(editor.outlinerMoveKeys, base.editor.outlinerMoveKeys)
  base.editor.outlinerFoldKeys = booleanValue(editor.outlinerFoldKeys, base.editor.outlinerFoldKeys)
  base.editor.outlinerGuides = booleanValue(editor.outlinerGuides, base.editor.outlinerGuides)
  base.editor.outlinerGuideClick = enumValue(editor.outlinerGuideClick, OUTLINER_GUIDE_CLICKS, base.editor.outlinerGuideClick)
  base.editor.outlinerDrag = booleanValue(editor.outlinerDrag, base.editor.outlinerDrag)
  base.editor.dragger = booleanValue(editor.dragger, base.editor.dragger)
  base.editor.draggerHandles = enumValue(editor.draggerHandles, DRAGGER_HANDLE_VISIBILITIES, base.editor.draggerHandles)
  base.editor.draggerHandleIcon = enumValue(editor.draggerHandleIcon, DRAGGER_HANDLE_ICONS, base.editor.draggerHandleIcon)
  base.editor.draggerHandleGlyph = draggerGlyph(
    editor.draggerHandleGlyph,
    base.editor.draggerHandleGlyph,
    DRAGGER_HANDLE_GLYPH_MAX,
  )
  base.editor.draggerHandleSize = integerInRange(
    editor.draggerHandleSize,
    DRAGGER_HANDLE_SIZE_RANGE[0],
    DRAGGER_HANDLE_SIZE_RANGE[1],
    base.editor.draggerHandleSize,
  )
  base.editor.draggerHandleOffset = integerInRange(
    editor.draggerHandleOffset,
    DRAGGER_HANDLE_OFFSET_RANGE[0],
    DRAGGER_HANDLE_OFFSET_RANGE[1],
    base.editor.draggerHandleOffset,
  )
  base.editor.draggerHandleSide = enumValue(editor.draggerHandleSide, DRAGGER_GUTTER_SIDES, base.editor.draggerHandleSide)
  base.editor.draggerHandleColorMode = enumValue(
    editor.draggerHandleColorMode,
    DRAGGER_COLOR_MODES,
    base.editor.draggerHandleColorMode,
  )
  base.editor.draggerHandleColor = hexOrNull(editor.draggerHandleColor) ?? base.editor.draggerHandleColor
  base.editor.draggerIndicatorColorMode = enumValue(
    editor.draggerIndicatorColorMode,
    DRAGGER_COLOR_MODES,
    base.editor.draggerIndicatorColorMode,
  )
  base.editor.draggerIndicatorColor = hexOrNull(editor.draggerIndicatorColor) ?? base.editor.draggerIndicatorColor
  base.editor.draggerMultiSelect = booleanValue(editor.draggerMultiSelect, base.editor.draggerMultiSelect)
  base.editor.draggerMultiSelectMs = integerInRange(
    editor.draggerMultiSelectMs,
    DRAGGER_MULTI_SELECT_RANGE[0],
    DRAGGER_MULTI_SELECT_RANGE[1],
    base.editor.draggerMultiSelectMs,
  )
  base.editor.draggerMobileArmMs = integerInRange(
    editor.draggerMobileArmMs,
    DRAGGER_MOBILE_ARM_RANGE[0],
    DRAGGER_MOBILE_ARM_RANGE[1],
    base.editor.draggerMobileArmMs,
  )
  base.editor.draggerAutoScroll = booleanValue(editor.draggerAutoScroll, base.editor.draggerAutoScroll)
  base.editor.draggerAutoScrollEdge = integerInRange(
    editor.draggerAutoScrollEdge,
    DRAGGER_AUTO_SCROLL_EDGE_RANGE[0],
    DRAGGER_AUTO_SCROLL_EDGE_RANGE[1],
    base.editor.draggerAutoScrollEdge,
  )
  base.editor.draggerAutoScrollSpeed = integerInRange(
    editor.draggerAutoScrollSpeed,
    DRAGGER_AUTO_SCROLL_SPEED_RANGE[0],
    DRAGGER_AUTO_SCROLL_SPEED_RANGE[1],
    base.editor.draggerAutoScrollSpeed,
  )
  base.editor.draggerHighlight = booleanValue(editor.draggerHighlight, base.editor.draggerHighlight)
  base.editor.draggerSelectionStyle = enumValue(
    editor.draggerSelectionStyle,
    DRAGGER_SELECTION_STYLES,
    base.editor.draggerSelectionStyle,
  )
  base.editor.draggerMobileTextDrag = booleanValue(editor.draggerMobileTextDrag, base.editor.draggerMobileTextDrag)
  base.editor.draggerExitDragModeAfterDrop = booleanValue(
    editor.draggerExitDragModeAfterDrop,
    base.editor.draggerExitDragModeAfterDrop,
  )
  base.editor.draggerDragModeButton = booleanValue(editor.draggerDragModeButton, base.editor.draggerDragModeButton)
  base.editor.draggerMoveKeys = booleanValue(editor.draggerMoveKeys, base.editor.draggerMoveKeys)
  base.editor.draggerBlockStyles = draggerBlockStyles(editor.draggerBlockStyles)
  base.editor.draggerMenuOrders = draggerMenuOrders(
    editor.draggerMenuOrders,
    base.editor.draggerBlockStyles.map((style) => style.id),
  )

  base.preview.layout = enumValue(preview.layout, EDITOR_LAYOUTS, base.preview.layout)
  base.preview.syncScroll = booleanValue(preview.syncScroll, base.preview.syncScroll)
  base.preview.showToc = booleanValue(preview.showToc, base.preview.showToc)
  base.preview.outlineMode = enumValue(preview.outlineMode, OUTLINE_MODES, base.preview.outlineMode)
  base.preview.outlineDefaultLevel = integerInRange(preview.outlineDefaultLevel, 1, 6, base.preview.outlineDefaultLevel)
  base.preview.outlineShowProgress = booleanValue(preview.outlineShowProgress, base.preview.outlineShowProgress)
  base.preview.outlineKeepSearch = booleanValue(preview.outlineKeepSearch, base.preview.outlineKeepSearch)
  base.preview.outlineDragEdits = booleanValue(preview.outlineDragEdits, base.preview.outlineDragEdits)
  base.preview.outlineAutoExpand = enumValue(preview.outlineAutoExpand, OUTLINE_AUTO_EXPANDS, base.preview.outlineAutoExpand)
  base.preview.outlineTooltipSide = enumValue(preview.outlineTooltipSide, OUTLINE_TOOLTIP_SIDES, base.preview.outlineTooltipSide)
  base.preview.outlineTruncateLength = integerInRange(preview.outlineTruncateLength, 0, 120, base.preview.outlineTruncateLength)
  base.preview.outlineMarkdownLabels = booleanValue(preview.outlineMarkdownLabels, base.preview.outlineMarkdownLabels)
  base.preview.outlineHoverPeek = booleanValue(preview.outlineHoverPeek, base.preview.outlineHoverPeek)
  base.preview.outlineTextDirection = enumValue(preview.outlineTextDirection, OUTLINE_TEXT_DIRECTIONS, base.preview.outlineTextDirection)
  base.preview.outlineShowReadingTime = booleanValue(preview.outlineShowReadingTime, base.preview.outlineShowReadingTime)
  base.preview.outlineReadingSpeed = integerInRange(preview.outlineReadingSpeed, 50, 1000, base.preview.outlineReadingSpeed)
  base.preview.outlineLocateByCursor = booleanValue(preview.outlineLocateByCursor, base.preview.outlineLocateByCursor)
  base.preview.contextMenu = booleanValue(preview.contextMenu, base.preview.contextMenu)
  base.preview.contextMenuToolbar = booleanValue(preview.contextMenuToolbar, base.preview.contextMenuToolbar)
  base.preview.contextMenuSearch = booleanValue(preview.contextMenuSearch, base.preview.contextMenuSearch)
  base.preview.math = booleanValue(preview.math, base.preview.math)
  base.preview.mermaid = booleanValue(preview.mermaid, base.preview.mermaid)
  base.preview.chart = booleanValue(preview.chart, base.preview.chart)
  base.preview.emojiShortcodes = booleanValue(preview.emojiShortcodes, base.preview.emojiShortcodes)
  base.preview.codeBlockCollapse = booleanValue(preview.codeBlockCollapse, base.preview.codeBlockCollapse)
  base.preview.codeBlockCollapseLines = integerInRange(
    preview.codeBlockCollapseLines,
    8,
    100,
    base.preview.codeBlockCollapseLines,
  )
  base.preview.codeFormatButton = booleanValue(preview.codeFormatButton, base.preview.codeFormatButton)
  base.preview.remoteImages = enumValue(preview.remoteImages, REMOTE_IMAGE_MODES, base.preview.remoteImages)
  base.preview.jsonView = enumValue(preview.jsonView, JSON_VIEW_MODES, base.preview.jsonView)
  base.preview.jsonFold = integerInRange(preview.jsonFold, 0, 8, base.preview.jsonFold)
  base.preview.jsonEditable = booleanValue(preview.jsonEditable, base.preview.jsonEditable)
  base.preview.jsonTolerant = booleanValue(preview.jsonTolerant, base.preview.jsonTolerant)
  base.preview.tableBubbleMenu = booleanValue(preview.tableBubbleMenu, base.preview.tableBubbleMenu)
  base.preview.mediaToolbar = booleanValue(preview.mediaToolbar, base.preview.mediaToolbar)
  base.preview.mediaAutoBundle = booleanValue(preview.mediaAutoBundle, base.preview.mediaAutoBundle)
  base.preview.mediaAutoBundleWrap = booleanValue(preview.mediaAutoBundleWrap, base.preview.mediaAutoBundleWrap)
  base.preview.linkHover = booleanValue(preview.linkHover, base.preview.linkHover)
  base.preview.linkHoverLinks = booleanValue(preview.linkHoverLinks, base.preview.linkHoverLinks)
  base.preview.linkHoverDelayMs = integerInRange(
    preview.linkHoverDelayMs,
    LINK_HOVER_DELAY_RANGE[0],
    LINK_HOVER_DELAY_RANGE[1],
    base.preview.linkHoverDelayMs,
  )
  base.preview.linkPreviewLength = integerInRange(
    preview.linkPreviewLength,
    LINK_PREVIEW_LENGTH_RANGE[0],
    LINK_PREVIEW_LENGTH_RANGE[1],
    base.preview.linkPreviewLength,
  )
  base.preview.pinnedWindowSize = enumValue(preview.pinnedWindowSize, PINNED_WINDOW_SIZES, base.preview.pinnedWindowSize)
  base.preview.pinnedWindowWidth = integerInRange(
    preview.pinnedWindowWidth,
    PINNED_WINDOW_WIDTH_RANGE[0],
    PINNED_WINDOW_WIDTH_RANGE[1],
    base.preview.pinnedWindowWidth,
  )
  base.preview.presentationSlideList = booleanValue(preview.presentationSlideList, base.preview.presentationSlideList)
  base.preview.presentationChartAnimation = booleanValue(preview.presentationChartAnimation, base.preview.presentationChartAnimation)
  base.preview.presentationAutoHideChrome = booleanValue(preview.presentationAutoHideChrome, base.preview.presentationAutoHideChrome)
  base.preview.pinnedWindowHeight = integerInRange(
    preview.pinnedWindowHeight,
    PINNED_WINDOW_HEIGHT_RANGE[0],
    PINNED_WINDOW_HEIGHT_RANGE[1],
    base.preview.pinnedWindowHeight,
  )

  base.properties.enabled = booleanValue(properties.enabled, base.properties.enabled)
  base.properties.showBanner = booleanValue(properties.showBanner, base.properties.showBanner)
  base.properties.showCover = booleanValue(properties.showCover, base.properties.showCover)
  base.properties.showIcon = booleanValue(properties.showIcon, base.properties.showIcon)
  base.properties.bannerProperty = trimmedText(properties.bannerProperty, PROPERTY_NAME_MAX) || base.properties.bannerProperty
  base.properties.iconProperty = trimmedText(properties.iconProperty, PROPERTY_NAME_MAX) || base.properties.iconProperty
  base.properties.coverShapeProperty = trimmedText(properties.coverShapeProperty, PROPERTY_NAME_MAX) || base.properties.coverShapeProperty
  base.properties.coverPositionProperty = trimmedText(properties.coverPositionProperty, PROPERTY_NAME_MAX) || base.properties.coverPositionProperty
  base.properties.bannerPositionProperty = trimmedText(properties.bannerPositionProperty, PROPERTY_NAME_MAX) || base.properties.bannerPositionProperty
  base.properties.coverProperties = Array.isArray(properties.coverProperties)
    ? propertyNameList(properties.coverProperties, PROPERTY_COVER_NAMES_MAX)
    : base.properties.coverProperties
  const propertyBudget: SizeBudget = { remaining: PROPERTY_BUDGET_TOTAL }
  base.properties.coverShape = enumValue(properties.coverShape, COVER_SHAPES, base.properties.coverShape)
  base.properties.coverPosition = enumValue(properties.coverPosition, COVER_POSITIONS, base.properties.coverPosition)
  base.properties.coverWidth = integerInRange(properties.coverWidth, PROPERTY_COVER_WIDTH_RANGE[0], PROPERTY_COVER_WIDTH_RANGE[1], base.properties.coverWidth)
  base.properties.coverWidth2 = integerInRange(properties.coverWidth2, PROPERTY_COVER_WIDTH_RANGE[0], PROPERTY_COVER_WIDTH_RANGE[1], base.properties.coverWidth2)
  base.properties.coverWidth3 = integerInRange(properties.coverWidth3, PROPERTY_COVER_WIDTH_RANGE[0], PROPERTY_COVER_WIDTH_RANGE[1], base.properties.coverWidth3)
  base.properties.coverMaxHeight = integerInRange(properties.coverMaxHeight, PROPERTY_COVER_WIDTH_RANGE[0], 1600, base.properties.coverMaxHeight)
  base.properties.bannerHeight = integerInRange(properties.bannerHeight, PROPERTY_BANNER_HEIGHT_RANGE[0], PROPERTY_BANNER_HEIGHT_RANGE[1], base.properties.bannerHeight)
  base.properties.bannerFade = booleanValue(properties.bannerFade, base.properties.bannerFade)
  base.properties.bannerPosition = integerInRange(properties.bannerPosition, 0, 100, base.properties.bannerPosition)
  base.properties.iconSize = integerInRange(properties.iconSize, PROPERTY_ICON_SIZE_RANGE[0], PROPERTY_ICON_SIZE_RANGE[1], base.properties.iconSize)
  base.properties.iconInline = booleanValue(properties.iconInline, base.properties.iconInline)
  base.properties.coloredValues = booleanValue(properties.coloredValues, base.properties.coloredValues)
  base.properties.hideHeader = booleanValue(properties.hideHeader, base.properties.hideHeader)
  base.properties.hideAddButton = booleanValue(properties.hideAddButton, base.properties.hideAddButton)
  base.properties.hideWholeBlockWhenEmpty = booleanValue(properties.hideWholeBlockWhenEmpty, base.properties.hideWholeBlockWhenEmpty)
  base.properties.revealHidden = booleanValue(properties.revealHidden, base.properties.revealHidden)
  base.properties.hideAllEmpty = booleanValue(properties.hideAllEmpty, base.properties.hideAllEmpty)
  base.properties.hidden = Array.isArray(properties.hidden)
    ? propertyNameList(properties.hidden, PROPERTY_LIST_MAX, propertyBudget)
    : base.properties.hidden
  base.properties.hiddenWhenEmpty = Array.isArray(properties.hiddenWhenEmpty)
    ? propertyNameList(properties.hiddenWhenEmpty, PROPERTY_LIST_MAX, propertyBudget)
    : base.properties.hiddenWhenEmpty
  base.properties.colors = colorMap(properties.colors, propertyBudget)
  base.properties.useCustomDateFormats = booleanValue(properties.useCustomDateFormats, base.properties.useCustomDateFormats)
  base.properties.dateFormat = trimmedText(properties.dateFormat, PROPERTY_DATE_PATTERN_MAX)
  base.properties.dateTimeFormat = trimmedText(properties.dateTimeFormat, PROPERTY_DATE_PATTERN_MAX)
  base.properties.relativeDateColors = booleanValue(properties.relativeDateColors, base.properties.relativeDateColors)
  base.properties.datePastColor = hexOrNull(properties.datePastColor)
  base.properties.datePresentColor = hexOrNull(properties.datePresentColor)
  base.properties.dateFutureColor = hexOrNull(properties.dateFutureColor)
  base.properties.progress = progressMap(properties.progress, propertyBudget)
  base.properties.formats = formatMap(properties.formats, propertyBudget)
  base.properties.selectOptions = optionsMap(properties.selectOptions, propertyBudget)
  base.properties.quickSearchKey = enumValue(properties.quickSearchKey, QUICK_SEARCH_KEYS, base.properties.quickSearchKey)

  base.backup.schedule = enumValue(
    backup.schedule,
    BACKUP_SCHEDULES,
    base.backup.schedule,
  )
  base.backup.retentionCount = integerInRange(backup.retentionCount, 0, 1000, base.backup.retentionCount)
  base.emailBackup.enabled = booleanValue(emailBackup.enabled, base.emailBackup.enabled)
  base.emailBackup.includeAttachments = booleanValue(
    emailBackup.includeAttachments,
    base.emailBackup.includeAttachments,
  )

  base.sync.realtime = booleanValue(sync.realtime, base.sync.realtime)
  base.sync.pollIntervalMs = integerInRange(
    sync.pollIntervalMs,
    5000,
    120_000,
    base.sync.pollIntervalMs,
  )

  base.search.enabled = booleanValue(search.enabled, base.search.enabled)
  base.search.useCache = booleanValue(search.useCache, base.search.useCache)
  base.search.ribbonButton = booleanValue(search.ribbonButton, base.search.ribbonButton)
  base.search.showExcerpt = booleanValue(search.showExcerpt, base.search.showExcerpt)
  base.search.plainExcerpt = booleanValue(search.plainExcerpt, base.search.plainExcerpt)
  base.search.renderLineReturnInExcerpts = booleanValue(
    search.renderLineReturnInExcerpts,
    base.search.renderLineReturnInExcerpts,
  )
  base.search.showCreateButton = booleanValue(search.showCreateButton, base.search.showCreateButton)
  base.search.showPreviousQueryResults = booleanValue(
    search.showPreviousQueryResults,
    base.search.showPreviousQueryResults,
  )
  base.search.maxEmbeds = integerInRange(search.maxEmbeds, 0, 10, base.search.maxEmbeds)
  base.search.maxResults = integerInRange(search.maxResults, 10, 100, base.search.maxResults)
  base.search.fuzziness = enumValue(search.fuzziness, OMNISEARCH_FUZZINESS, base.search.fuzziness)
  base.search.simpleSearch = booleanValue(search.simpleSearch, base.search.simpleSearch)
  base.search.ignoreDiacritics = booleanValue(search.ignoreDiacritics, base.search.ignoreDiacritics)
  base.search.splitCamelCase = booleanValue(search.splitCamelCase, base.search.splitCamelCase)
  base.search.cjkBigrams = booleanValue(search.cjkBigrams, base.search.cjkBigrams)
  base.search.pinyinSearch = booleanValue(search.pinyinSearch, base.search.pinyinSearch)
  base.search.recencyBoost = enumValue(search.recencyBoost, OMNISEARCH_RECENCY, base.search.recencyBoost)
  base.search.weightTitle = halfStepInRange(search.weightTitle, SEARCH_WEIGHT_RANGE, base.search.weightTitle)
  base.search.weightFolder = halfStepInRange(search.weightFolder, SEARCH_WEIGHT_RANGE, base.search.weightFolder)
  base.search.weightH1 = halfStepInRange(search.weightH1, SEARCH_WEIGHT_RANGE, base.search.weightH1)
  base.search.weightH2 = halfStepInRange(search.weightH2, SEARCH_WEIGHT_RANGE, base.search.weightH2)
  base.search.weightH3 = halfStepInRange(search.weightH3, SEARCH_WEIGHT_RANGE, base.search.weightH3)
  base.search.weightTags = halfStepInRange(search.weightTags, SEARCH_WEIGHT_RANGE, base.search.weightTags)
  base.search.weightCustomProperties = Array.isArray(search.weightCustomProperties)
    ? search.weightCustomProperties
      .map((item) => {
        const record = asRecord(item)
        return {
          name: trimmedText(record.name, PROPERTY_NAME_MAX),
          weight: numberInRange(record.weight, SEARCH_PROPERTY_WEIGHT_RANGE[0], SEARCH_PROPERTY_WEIGHT_RANGE[1], 1),
        }
      })
      .filter((item) => item.name)
      .slice(0, SEARCH_CUSTOM_PROPERTIES_MAX)
    : base.search.weightCustomProperties
  base.search.downrankedFolders = Array.isArray(search.downrankedFolders)
    ? uniqueFolderPaths(search.downrankedFolders, SEARCH_DOWNRANKED_FOLDERS_MAX)
    : base.search.downrankedFolders
  base.search.hideArchived = booleanValue(search.hideArchived, base.search.hideArchived)
  base.search.displayTitleProperty = trimmedText(search.displayTitleProperty, SEARCH_DISPLAY_TITLE_MAX)
  base.search.maxIndexedNotes = integerInRange(search.maxIndexedNotes, 200, 20000, base.search.maxIndexedNotes)
  base.search.maxContentChars = integerInRange(search.maxContentChars, 2000, 200000, base.search.maxContentChars)
  base.search.pdfOcrEnabled = booleanValue(search.pdfOcrEnabled, base.search.pdfOcrEnabled)
  base.search.indexStorageMb = integerInRange(search.indexStorageMb, 8, 512, base.search.indexStorageMb)
  base.search.savedSearches = savedNoteSearches(search.savedSearches)
  base.dataview.enabled = booleanValue(dataview.enabled, base.dataview.enabled)
  base.dataview.inlineQueries = booleanValue(dataview.inlineQueries, base.dataview.inlineQueries)
  base.dataview.inlineFields = booleanValue(dataview.inlineFields, base.dataview.inlineFields)
  base.dataview.jsBlocks = booleanValue(dataview.jsBlocks, base.dataview.jsBlocks)
  base.dataview.includeArchived = booleanValue(dataview.includeArchived, base.dataview.includeArchived)
  base.dataview.showErrorDetails = booleanValue(dataview.showErrorDetails, base.dataview.showErrorDetails)
  base.dataview.liveRefresh = booleanValue(dataview.liveRefresh, base.dataview.liveRefresh)
  base.dataview.renderNullAs = trimmedText(dataview.renderNullAs, 24)
  base.dataview.dateFormat = trimmedText(dataview.dateFormat, 40) || DEFAULT_SETTINGS.dataview.dateFormat
  base.dataview.datetimeFormat = trimmedText(dataview.datetimeFormat, 40) || DEFAULT_SETTINGS.dataview.datetimeFormat
  base.dataview.durationFormat = enumValue(dataview.durationFormat, DURATION_FORMATS, base.dataview.durationFormat)
  base.dataview.maxRows = integerInRange(dataview.maxRows, 10, 2000, base.dataview.maxRows)
  base.dataview.bodyLimit = integerInRange(dataview.bodyLimit, 20, 5000, base.dataview.bodyLimit)
  base.dataview.tableIdColumnName = trimmedText(dataview.tableIdColumnName, 40) || DEFAULT_SETTINGS.dataview.tableIdColumnName
  base.dataview.tableGroupColumnName = trimmedText(dataview.tableGroupColumnName, 40) || DEFAULT_SETTINGS.dataview.tableGroupColumnName
  base.dataview.maxRecursiveRenderDepth = integerInRange(dataview.maxRecursiveRenderDepth, 1, 12, base.dataview.maxRecursiveRenderDepth)
  base.dataview.showResultCount = booleanValue(dataview.showResultCount, base.dataview.showResultCount)
  base.dataview.warnOnEmptyResult = booleanValue(dataview.warnOnEmptyResult, base.dataview.warnOnEmptyResult)
  base.dataview.inlineJsQueries = booleanValue(dataview.inlineJsQueries, base.dataview.inlineJsQueries)
  // A stored settings blob written before this setting existed has no key at all, which must mean the
  // default prefix rather than "off"; an explicit empty string is the reader turning it off. A prefix
  // starting with `=` would turn every inline query into code, so that shape falls back too.
  const inlineJsPrefix = dataview.inlineJsQueryPrefix === undefined
    ? DEFAULT_SETTINGS.dataview.inlineJsQueryPrefix
    : trimmedText(dataview.inlineJsQueryPrefix, 8)
  base.dataview.inlineJsQueryPrefix = inlineJsPrefix.startsWith('=') ? DEFAULT_SETTINGS.dataview.inlineJsQueryPrefix : inlineJsPrefix
  base.dataview.inlineQueriesInCodeblocks = booleanValue(dataview.inlineQueriesInCodeblocks, base.dataview.inlineQueriesInCodeblocks)
  base.dataview.prettyInlineFieldsLivePreview = booleanValue(dataview.prettyInlineFieldsLivePreview, base.dataview.prettyInlineFieldsLivePreview)
  base.dataview.allowHtmlInExports = booleanValue(dataview.allowHtmlInExports, base.dataview.allowHtmlInExports)
  base.dataview.savedQueries = savedDataviewQueries(dataview.savedQueries)
  base.dataview.taskCompletionTracking = booleanValue(dataview.taskCompletionTracking, base.dataview.taskCompletionTracking)
  base.dataview.taskCompletionUseEmojiShorthand = booleanValue(dataview.taskCompletionUseEmojiShorthand, base.dataview.taskCompletionUseEmojiShorthand)
  base.dataview.recursiveSubTaskCompletion = booleanValue(dataview.recursiveSubTaskCompletion, base.dataview.recursiveSubTaskCompletion)
  base.dataview.taskCompletionText = trimmedText(dataview.taskCompletionText, 40) || DEFAULT_SETTINGS.dataview.taskCompletionText
  base.dataview.taskCompletionDateFormat = trimmedText(dataview.taskCompletionDateFormat, 40) || DEFAULT_SETTINGS.dataview.taskCompletionDateFormat

  // The task section is the one place a reader describes characters that then get written into every
  // note they tick, so each row is checked to the shape the status registry accepts: one character for
  // the symbol and its successor, a type from the fixed list, and no symbol twice. Anything else is
  // dropped rather than repaired, because a half-valid status row would decide what a click does.
  const tasks = (src.tasks ?? {}) as Partial<TasksSettings>
  base.tasks.statuses = taskStatusList(tasks.statuses)
  base.tasks.setCancelledDate = booleanValue(tasks.setCancelledDate, base.tasks.setCancelledDate)
  base.tasks.setCreatedDate = booleanValue(tasks.setCreatedDate, base.tasks.setCreatedDate)
  base.tasks.recurrenceOnNextLine = booleanValue(tasks.recurrenceOnNextLine, base.tasks.recurrenceOnNextLine)
  base.tasks.globalFilter = trimmedText(tasks.globalFilter, 40)
  base.tasks.defaultHiddenFields = taskFieldList(tasks.defaultHiddenFields)
  base.tasks.autoSuggestMinMatch = integerInRange(tasks.autoSuggestMinMatch, 0, 10, DEFAULT_SETTINGS.tasks.autoSuggestMinMatch)
  base.tasks.autoSuggestMaxItems = integerInRange(tasks.autoSuggestMaxItems, 1, 20, DEFAULT_SETTINGS.tasks.autoSuggestMaxItems)

  // The reading section is small and every one of its values is a choice the panel offers, so an
  // out-of-range or unknown spelling falls back rather than being clamped into a setting the
  // reader cannot name. A refresh interval of 0 is a real answer ("only when I ask"), which is
  // why the interval keeps its zero and the measure width keeps only its three widths.
  base.rss.refreshIntervalMinutes = integerInRange(rss.refreshIntervalMinutes, 0, 720, DEFAULT_SETTINGS.rss.refreshIntervalMinutes)
  base.rss.defaultFilter = enumValue(rss.defaultFilter, RSS_DEFAULT_FILTERS, DEFAULT_SETTINGS.rss.defaultFilter)
  base.rss.markReadOnOpen = booleanValue(rss.markReadOnOpen, DEFAULT_SETTINGS.rss.markReadOnOpen)
  base.rss.images = enumValue(rss.images, RSS_IMAGE_MODES, DEFAULT_SETTINGS.rss.images)
  base.rss.showThumbnails = booleanValue(rss.showThumbnails, DEFAULT_SETTINGS.rss.showThumbnails)
  base.rss.readingFont = enumValue(rss.readingFont, RSS_READING_FONTS, DEFAULT_SETTINGS.rss.readingFont)
  base.rss.fontSize = integerInRange(rss.fontSize, RSS_FONT_SIZE_RANGE[0], RSS_FONT_SIZE_RANGE[1], DEFAULT_SETTINGS.rss.fontSize)
  base.rss.lineHeight = numberInRange(rss.lineHeight, RSS_LINE_HEIGHT_RANGE[0], RSS_LINE_HEIGHT_RANGE[1], DEFAULT_SETTINGS.rss.lineHeight)
  base.rss.columnWidth = RSS_COLUMN_WIDTHS.includes(Number(rss.columnWidth) as 28) ? Number(rss.columnWidth) as 28 | 36 | 44 : DEFAULT_SETTINGS.rss.columnWidth
  base.rss.sortOrder = enumValue(rss.sortOrder, RSS_SORT_ORDERS, DEFAULT_SETTINGS.rss.sortOrder)
  base.rss.density = enumValue(rss.density, RSS_LIST_DENSITIES, DEFAULT_SETTINGS.rss.density)
  base.rss.readingTheme = enumValue(rss.readingTheme, RSS_READING_THEMES, DEFAULT_SETTINGS.rss.readingTheme)
  base.rss.listWidth = integerInRange(rss.listWidth, RSS_LIST_WIDTH_RANGE[0], RSS_LIST_WIDTH_RANGE[1], DEFAULT_SETTINGS.rss.listWidth)
  base.rss.customFont = typeof rss.customFont === 'string' ? rss.customFont.slice(0, 80) : DEFAULT_SETTINGS.rss.customFont
  base.rss.markReadOnScroll = booleanValue(rss.markReadOnScroll, DEFAULT_SETTINGS.rss.markReadOnScroll)
  base.rss.keyboardShortcuts = booleanValue(rss.keyboardShortcuts, DEFAULT_SETTINGS.rss.keyboardShortcuts)
  base.rss.articleFolder = trimmedText(rss.articleFolder, 120)
  base.rss.dailyNoteTitle = trimmedText(rss.dailyNoteTitle, 60) || DEFAULT_SETTINGS.rss.dailyNoteTitle
  base.rss.aiEnabled = booleanValue(rss.aiEnabled, DEFAULT_SETTINGS.rss.aiEnabled)
  base.rss.aiLanguage = enumValue(rss.aiLanguage, RSS_AI_LANGUAGES, DEFAULT_SETTINGS.rss.aiLanguage)
  base.rss.savedViews = rssSavedViews(rss.savedViews)

  base.templater = normalizeTemplaterSettings(src.templater)

  return base
}

export function sameFlatRecord(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

export function mergeSettingsPatch(current: unknown, patch: unknown): UserSettings {
  const previous = asRecord(current)
  const incoming = asRecord(patch)
  const combined: Record<string, unknown> = { ...previous }
  for (const section of SETTINGS_SECTIONS) {
    const delta = asRecord(incoming[section])
    combined[section] = Object.keys(delta).length
      ? { ...asRecord(previous[section]), ...delta }
      : previous[section]
  }
  // A board-keyed map is patched one entry at a time; a shallow merge would drop the other boards.
  const notificationPatch = asRecord(asRecord(incoming.project).notifications)
  if (Object.keys(notificationPatch).length) {
    combined.project = {
      ...asRecord(previous.project),
      ...asRecord(incoming.project),
      notifications: { ...asRecord(asRecord(previous.project).notifications), ...notificationPatch },
    }
  }
  const personalViewsPatch = asRecord(asRecord(incoming.project).personalViews)
  if (Object.keys(personalViewsPatch).length) {
    combined.project = {
      ...asRecord(previous.project),
      ...asRecord(incoming.project),
      personalViews: { ...asRecord(asRecord(previous.project).personalViews), ...personalViewsPatch },
    }
  }
  const next: Record<string, unknown> = { ...mergeSettings(combined) }
  for (const section of SETTINGS_SECTIONS) {
    const before = asRecord(previous[section])
    if (Object.keys(before).length && sameFlatRecord(asRecord(next[section]), before))
      next[section] = before
  }
  return next as unknown as UserSettings
}

export function cloneDefaultSettings(): UserSettings {
  return {
    appearance: { ...DEFAULT_SETTINGS.appearance },
    editor: {
      ...DEFAULT_SETTINGS.editor,
      draggerMenuOrders: {
        root: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.root],
        heading: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.heading],
        list: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.list],
        callout: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.callout],
        custom: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.custom],
      },
      draggerBlockStyles: [],
    },
    linter: {
      ...DEFAULT_LINTER_SETTINGS,
      ruleConfigs: {},
      customRegexes: [],
      foldersToIgnore: [],
      filesToIgnore: [],
      commonStyles: { ...DEFAULT_LINTER_SETTINGS.commonStyles },
    },
    preview: { ...DEFAULT_SETTINGS.preview },
    properties: {
      ...DEFAULT_SETTINGS.properties,
      coverProperties: [...DEFAULT_SETTINGS.properties.coverProperties],
      hidden: [...DEFAULT_SETTINGS.properties.hidden],
      hiddenWhenEmpty: [...DEFAULT_SETTINGS.properties.hiddenWhenEmpty],
      colors: {},
      progress: {},
      formats: {},
      selectOptions: {},
    },
    backup: { ...DEFAULT_SETTINGS.backup },
    emailBackup: { ...DEFAULT_SETTINGS.emailBackup },
    sync: { ...DEFAULT_SETTINGS.sync },
    notes: { ...DEFAULT_SETTINGS.notes, offlineNoteIds: [] },
    search: {
      ...DEFAULT_SETTINGS.search,
      weightCustomProperties: [],
      downrankedFolders: [],
      savedSearches: [],
    },
    dataview: {
      ...DEFAULT_SETTINGS.dataview,
      savedQueries: [],
    },
    tasks: {
      ...DEFAULT_SETTINGS.tasks,
      statuses: [],
      defaultHiddenFields: [],
    },
    rss: { ...DEFAULT_SETTINGS.rss, savedViews: [] },
    templater: {
      ...DEFAULT_SETTINGS.templater,
      folderTemplates: [],
      fileTemplates: [],
      ignoreFoldersOnCreation: [],
      startupTemplates: [],
      templateHotkeys: [],
    },
    todo: {
      ...DEFAULT_SETTINGS.todo,
      savedFilters: [],
      templates: [],
      // A nested subgroup needs its own copy: a shallow spread would hand every clone the same
      // `pomodoro` object, and one reader's edit would show up in the next one's defaults.
      focus: {
        ...DEFAULT_TODO_FOCUS,
        pomodoro: { ...DEFAULT_TODO_FOCUS.pomodoro },
        flowtime: { ...DEFAULT_TODO_FOCUS.flowtime },
      },
      workday: { ...DEFAULT_TODO_WORKDAY },
    },
    project: {
      pinnedBoards: [...DEFAULT_SETTINGS.project.pinnedBoards],
      starredBoards: [...DEFAULT_SETTINGS.project.starredBoards],
      notifications: { ...DEFAULT_SETTINGS.project.notifications },
      personalViews: { ...DEFAULT_SETTINGS.project.personalViews },
      capacityMinutesPerWeek: DEFAULT_SETTINGS.project.capacityMinutesPerWeek,
    },
  }
}
