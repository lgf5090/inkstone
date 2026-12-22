import type { Dispatch, SetStateAction } from 'react'
import type { MenuItem } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { Menu, Modal } from '../../../components/overlay'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import type { DiagramDdlPlan } from './diagram-ddl'
import type { DiagramDraft } from './diagram'
import type { ErdMenuState } from './erd-view-support'
import { RelationshipDialog, type RelationshipInput } from './RelationshipDialog'
import { TableCreateDialog, type CreateTableColumn } from './TableCreateDialog'
import { DdlPreviewDialog } from './DdlPreviewDialog'

type ErdDialogsProps = {
  menu: ErdMenuState | null
  menuItems: MenuItem[]
  onMenuClose: () => void
  createOpen: boolean
  onCreateClose: () => void
  onCreateTable: (name: string, columns: CreateTableColumn[]) => Promise<boolean>
  rename: { tableId: string; value: string } | null
  setRename: Dispatch<SetStateAction<{ tableId: string; value: string } | null>>
  onConfirmRename: () => void
  relationDialog: { initial: Partial<RelationshipInput> } | null
  onRelationClose: () => void
  activeDraft: DiagramDraft | null
  onApplyRelationship: (input: RelationshipInput) => void
  onDeleteRelation: (constraintId?: string, startTableId?: string) => void
  preview: DiagramDdlPlan | null
  remote?: boolean
  saving: boolean
  onPreviewClose: () => void
  onExecute: () => void
}

export function ErdDialogs({
  menu, menuItems, onMenuClose, createOpen, onCreateClose, onCreateTable, rename, setRename,
  onConfirmRename, relationDialog, onRelationClose, activeDraft, onApplyRelationship,
  onDeleteRelation, preview, remote, saving, onPreviewClose, onExecute,
}: ErdDialogsProps) {
  return (
    <>
      <Menu
        anchor={{ x: menu?.x ?? 0, y: menu?.y ?? 0 }}
        open={menu !== null}
      onClose={onMenuClose}
        items={menuItems}
        label={t('development.database.erd.actions')}
        width={192}
      />

      <TableCreateDialog
        open={createOpen}
      onClose={onCreateClose}
        onConfirm={onCreateTable}
      />

      <Modal
        open={rename !== null}
      onClose={() => setRename(null)}
        title={t('development.database.diagram.rename_title', { table: rename?.tableId ?? '' })}
        width={420}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRename(null)}>
              {t('development.database.common.cancel')}
            </Button>
            <Button size="sm" onClick={onConfirmRename}>
              {t('development.database.diagram.rename')}
            </Button>
          </>
        }
      >
        <Field label={t('development.database.schema.table_name')} required>
          <Input
            value={rename?.value ?? ''}
            onChange={(event) => setRename((current) => current ? { ...current, value: event.target.value } : current)}
            onKeyDown={(event) => {
            if (isImeComposing(event)) return
            if (isEnterKey(event)) {
              event.preventDefault()
              onConfirmRename()
            }
          }}
            aria-label={t('development.database.schema.table_name')}
          />
        </Field>
      </Modal>

      {relationDialog && (
        <RelationshipDialog
          draft={activeDraft ?? { tables: [], relationships: [] }}
          initial={relationDialog.initial}
          onClose={onRelationClose}
          onSubmit={onApplyRelationship}
          onDelete={(constraintId, startTableId) => {
            onDeleteRelation(constraintId, startTableId)
            onRelationClose()
          }}
        />
      )}

      <DdlPreviewDialog
        plan={preview}
        remote={Boolean(remote)}
        executing={saving}
        onClose={onPreviewClose}
        onExecute={onExecute}
      />

    </>
  )
}
