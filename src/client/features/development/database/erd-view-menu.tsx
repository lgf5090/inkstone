import { Copy, Pencil, Table2, Trash2 } from 'lucide-react'
import type { MenuItem } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { findTable, type DiagramDraft } from './diagram'

export function buildErdMenuItems(options: {
  table: string | null
  mode: 'view' | 'edit'
  activeDraft: DiagramDraft | null
  onOpenData?: (table: string) => void
  onOpenSchema?: (table: string) => void
  onClose: () => void
  onRename: (next: { tableId: string; value: string }) => void | Promise<void>
  onDuplicate: (tableId: string) => void
  onDelete: (ids: Set<string>) => void | Promise<void>
}): MenuItem[] {
  const { table, mode, activeDraft, onOpenData, onOpenSchema, onClose, onRename, onDuplicate, onDelete } = options
  const menuItems: MenuItem[] = []
  if (!table) return menuItems
  if (onOpenData) {
    menuItems.push({
      id: 'view-data',
      label: t('development.database.erd.view_data'),
      icon: <Table2 size={13} aria-hidden="true" />,
      onSelect: () => {
        onOpenData(table)
        onClose()
      },
    })
  }
  if (onOpenSchema) {
    menuItems.push({
      id: 'edit-schema',
      label: t('development.database.erd.edit_schema'),
      icon: <Pencil size={13} aria-hidden="true" />,
      onSelect: () => {
        onOpenSchema(table)
        onClose()
      },
    })
  }
  if (mode === 'edit') {
    menuItems.push(
      {
        id: 'rename',
        label: t('development.database.diagram.rename'),
        icon: <Pencil size={13} aria-hidden="true" />,
        onSelect: async () => {
          const current = findTable(activeDraft!, table)
          await onRename({ tableId: table, value: current?.name ?? table })
          onClose()
        },
      },
      {
        id: 'duplicate',
        label: t('development.database.diagram.duplicate'),
        icon: <Copy size={13} aria-hidden="true" />,
        onSelect: () => {
          onDuplicate(table)
          onClose()
        },
      },
      {
        id: 'delete',
        label: t('development.database.diagram.delete_table'),
        icon: <Trash2 size={13} aria-hidden="true" />,
        tone: 'danger',
        onSelect: async () => {
          await onDelete(new Set([table]))
          onClose()
        },
      },
    )
  }
  return menuItems
}
