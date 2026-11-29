import { useRef, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import type { SchemaModel } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Checkbox } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import type { StudioDriver } from './drivers'
import { downloadTextFile } from './export-utils'
import { buildDatabaseDump, DataTransferCancelledError, DEFAULT_DUMP_BUDGET } from './transfer-ops'

export interface DatabaseDumpDialogProps {
  open: boolean
  driver: StudioDriver
  schema: SchemaModel
  connectionName: string
  onClose: () => void
  onError: (message: string) => void
}

export function DatabaseDumpDialog({ open, driver, schema, connectionName, onClose, onError }: DatabaseDumpDialogProps) {
  const [includeStructure, setIncludeStructure] = useState(true)
  const [includeData, setIncludeData] = useState(true)
  const [includeObjects, setIncludeObjects] = useState(true)
  const [dropFirst, setDropFirst] = useState(false)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; table: string } | null>(null)
  const cancelRef = useRef(false)

  const run = async () => {
    if (running) return
    cancelRef.current = false
    setRunning(true)
    try {
      const plan = await buildDatabaseDump(driver, schema, {
        includeStructure,
        includeData,
        includeObjects,
        dropFirst,
        shouldCancel: () => cancelRef.current,
        onProgress: (table, done, total) => setProgress({ done, total, table }),
      })
      if (cancelRef.current) throw new DataTransferCancelledError()
      const base = (connectionName || 'database').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '-')
      downloadTextFile(`${base}.dump.sql`, plan.sql, 'application/sql')
      useUi.getState().toast({
        title: t('development.database.dump.done'),
        tone: 'success',
      })
      onClose()
    } catch (error) {
      if (error instanceof DataTransferCancelledError) return
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      setRunning(false)
      setProgress(null)
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => { if (!running) onClose() }}
      title={t('development.database.dump.title')}
      description={t('development.database.dump.hint', { tables: schema.tables.length })}
      width={480}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={running}>{t('development.database.common.cancel')}</Button>
          <Button size="sm" onClick={() => void run()} disabled={running || (!includeStructure && !includeData && !includeObjects)}>
            {running ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            {t('development.database.dump.run')}
          </Button>
        </>
      }
    >
      <div className="space-y-2.5">
        {([
          [includeStructure, setIncludeStructure, 'structure'],
          [includeData, setIncludeData, 'data'],
          [includeObjects, setIncludeObjects, 'objects'],
          [dropFirst, setDropFirst, 'drop'],
        ] as const).map(([checked, setChecked, key]) => (
          <label key={key} className="flex items-center gap-2">
            <Checkbox checked={checked} onChange={setChecked} ariaLabel={t(`development.database.dump.${key}`)} />
            <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{t(`development.database.dump.${key}`)}</span>
          </label>
        ))}
        <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">{t('development.database.dump.warning', { rows: DEFAULT_DUMP_BUDGET.maxRowsPerTable })}</p>
        {progress && (
          <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]" role="status">
            <Loader2 size={12} className="animate-spin" />
            {t('development.database.dump.progress', { done: progress.done, total: progress.total, table: progress.table })}
            <Button variant="ghost" size="sm" onClick={() => { cancelRef.current = true }}>{t('development.database.transfer.stop')}</Button>
          </div>
        )}
      </div>
    </Modal>
  )
}
