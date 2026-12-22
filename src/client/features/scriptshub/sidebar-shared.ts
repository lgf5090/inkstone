
import { FileCode2, Pin, Star, Trash2, Upload } from 'lucide-react'

import type { MessageKey } from '@shared/locales/en-US'

export const SNIPPET_DRAG = 'application/x-scriptshub-snippet'

export const FOLDER_DRAG = 'application/x-scriptshub-folder'

export type FilterId = 'all' | 'favorites' | 'pinned' | 'published' | 'deprecated' | 'trash'

export const FILTERS: Array<{ id: FilterId; labelKey: MessageKey; icon: typeof Star }> = [
  { id: 'all', labelKey: 'scriptshub.sidebar.all', icon: FileCode2 },
  { id: 'favorites', labelKey: 'scriptshub.sidebar.favorites', icon: Star },
  { id: 'pinned', labelKey: 'scriptshub.sidebar.pinned', icon: Pin },
  { id: 'published', labelKey: 'scriptshub.sidebar.published', icon: Upload },
  { id: 'deprecated', labelKey: 'scriptshub.sidebar.deprecated', icon: Trash2 },
  { id: 'trash', labelKey: 'scriptshub.sidebar.trash', icon: Trash2 },
]

export interface NameDialogState {
  kind: 'folder' | 'tag'
  mode: 'create' | 'rename'
  id?: string
  parentId?: string | null
  name: string
  color: string | null
}
