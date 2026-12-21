/** Top-level user and project settings contracts. */
import type { ProjectViewFields } from './project/model'
import type { LinterSettings } from './linter'
import type { DataviewSettings, TasksSettings } from './types-dataview-settings'
import type { AppearanceSettings, EditorSettings, PreviewSettings, PropertySettings } from './types-editor-settings'
import type { BackupSettings, EmailBackupSettings, NotesSettings, SyncSettings } from './types-notes-settings'
import type { RssSettings } from './types-rss-settings'
import type { SearchSettings } from './types-search-settings'
import type { TemplaterSettings } from './types-templater-settings'
import type { TodoSettings } from './types-todo-settings'
export interface UserSettings {
  appearance: AppearanceSettings
  /** The markdown linter: which rules are on, what each one wants, and what to leave alone. */
  linter: LinterSettings
  editor: EditorSettings
  preview: PreviewSettings
  properties: PropertySettings
  backup: BackupSettings
  emailBackup: EmailBackupSettings
  sync: SyncSettings
  notes: NotesSettings
  search: SearchSettings
  dataview: DataviewSettings
  tasks: TasksSettings
  rss: RssSettings
  templater: TemplaterSettings
  todo: TodoSettings
  project: ProjectSettings
}

/**
 * The project app's per-reader board marks. They live in the account settings rather than in one
 * browser's storage so a pin or a favourite follows the reader to the next device.
 */
export interface ProjectSettings {
  pinnedBoards: string[]
  starredBoards: string[]
  notifications: Record<string, 'all' | 'mentions' | 'off'>
  personalViews: Record<string, Partial<ProjectViewFields>>
  capacityMinutesPerWeek: number
}
