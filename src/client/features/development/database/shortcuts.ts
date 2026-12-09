import type { MessageKey } from '../../../lib/i18n'

export interface StudioShortcutItem {
  /** Combo understood by `Kbd`/`prettyCombo` (e.g. `mod+enter`). */
  combo?: string
  /** Literal key caps for keys that are not a chord (Arrow keys, Home/End). */
  keys?: string[]
  labelKey: MessageKey
}

export interface StudioShortcutGroup {
  id: string
  labelKey: MessageKey
  items: StudioShortcutItem[]
}

/**
 * The chips below mirror handlers that live in CodeMirror (`SqlEditorImpl`), the grid
 * (`ResultGrid`) and the Studio shell (`StudioApp`). They are documentation only: each handler
 * keeps answering its own chord, so the list never intercepts a key.
 */
export const STUDIO_SHORTCUT_GROUPS: StudioShortcutGroup[] = [
  {
    id: 'query',
    labelKey: 'development.database.shortcuts.group_query',
    items: [
      { combo: 'mod+enter', labelKey: 'development.database.shortcuts.run_statement' },
      { combo: 'mod+shift+enter', labelKey: 'development.database.shortcuts.run_all' },
      { combo: 'mod+shift+f', labelKey: 'development.database.shortcuts.format_sql' },
      { combo: 'mod+=', labelKey: 'development.database.shortcuts.font_up' },
      { combo: 'mod+-', labelKey: 'development.database.shortcuts.font_down' },
    ],
  },
  {
    id: 'grid',
    labelKey: 'development.database.shortcuts.group_grid',
    items: [
      { keys: ['↑', '↓', '←', '→'], labelKey: 'development.database.shortcuts.move_cells' },
      { keys: ['Page Up', 'Page Down'], labelKey: 'development.database.shortcuts.page_cells' },
      { keys: ['Home', 'End'], labelKey: 'development.database.shortcuts.row_edges' },
      { combo: 'mod+home', labelKey: 'development.database.shortcuts.grid_edges' },
      { keys: ['Enter', 'F2'], labelKey: 'development.database.shortcuts.edit_cell' },
      { combo: 'shift+enter', labelKey: 'development.database.shortcuts.row_detail' },
      { keys: ['Space'], labelKey: 'development.database.shortcuts.select_row' },
      { combo: 'mod+c', labelKey: 'development.database.shortcuts.copy_cell' },
    ],
  },
  {
    id: 'navigation',
    labelKey: 'development.database.shortcuts.group_navigation',
    items: [
      { combo: 'mod+k', labelKey: 'development.database.shortcuts.palette' },
    ],
  },
]
