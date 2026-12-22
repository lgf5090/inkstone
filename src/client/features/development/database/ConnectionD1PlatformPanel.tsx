import type { RefObject } from 'react'
import { Loader2 } from 'lucide-react'
import type { D1DatabaseInfo, D1DatabasePage, D1RestoreResult, D1SqlExportResult, D1SqlImportResult, D1TimeTravelInfo, DatabaseConnectionView } from '@shared/development/database/types'
import { D1_NATIVE_IMPORT_MAX_BYTES, D1_PLATFORM_CAPABILITIES } from '@shared/development/database/types'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { t } from '../../../lib/i18n'

type ConnectionD1PlatformPanelProps = {
  savedD1Connection: DatabaseConnectionView | null
  d1PlatformError: string | null
  d1PlatformLoading: boolean
  d1DatabasePage: D1DatabasePage | null
  newD1DatabaseName: string
  setNewD1DatabaseName: (value: string) => void
  timeTravelTimestamp: string
  setTimeTravelTimestamp: (value: string) => void
  timeTravelInfo: D1TimeTravelInfo | null
  d1Bookmark: string
  setD1Bookmark: (value: string) => void
  restoreResult: D1RestoreResult | null
  nativeExport: D1SqlExportResult | null
  nativeImportFile: File | null
  nativeImportResult: D1SqlImportResult | null
  d1TransferBusy: 'export' | 'import' | null
  importFileInput: RefObject<HTMLInputElement | null>
  transferAbort: RefObject<AbortController | null>
  onClose: () => void
  onLoadDatabasePage: (page: number, includeTimeTravel?: boolean) => void
  onCreate: () => void
  onDelete: (database: D1DatabaseInfo) => void
  onRestore: () => void
  onExport: () => void
  onChooseImport: (next: File | null) => void
  onImport: () => void
}

export function ConnectionD1PlatformPanel({
  savedD1Connection, d1PlatformError, d1PlatformLoading, d1DatabasePage, newD1DatabaseName,
  setNewD1DatabaseName, timeTravelTimestamp, setTimeTravelTimestamp, timeTravelInfo, d1Bookmark,
  setD1Bookmark, restoreResult, nativeExport, nativeImportFile, nativeImportResult, d1TransferBusy,
  importFileInput, transferAbort, onClose, onLoadDatabasePage, onCreate, onDelete, onRestore, onExport,
  onChooseImport, onImport,
}: ConnectionD1PlatformPanelProps) {
  return (
<section
  aria-label={t('development.database.platform.d1.title')}
  className="space-y-3 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-inset)] p-3"
>
  <div className="flex items-center justify-between gap-2">
    <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.d1.title')}</h3>
    <Button variant="ghost" size="sm" onClick={onClose}>{t('common.close')}</Button>
  </div>
  <ul aria-label={t('development.database.platform.d1.capabilities_label')} className="space-y-1 text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
    {D1_PLATFORM_CAPABILITIES.listDatabases && <li>{t('development.database.platform.d1.list_capability')}</li>}
    {D1_PLATFORM_CAPABILITIES.createDatabase && <li>{t('development.database.platform.d1.create_capability')}</li>}
    {D1_PLATFORM_CAPABILITIES.deleteDatabase && <li>{t('development.database.platform.d1.delete_capability')}</li>}
    {!D1_PLATFORM_CAPABILITIES.renameDatabase && (
      <li className="text-[var(--warning)]">
        {t('development.database.platform.d1.rename_unavailable', { reason: t('development.database.platform.d1.rename_reason') })}
      </li>
    )}
    {D1_PLATFORM_CAPABILITIES.nativeSqlExport && D1_PLATFORM_CAPABILITIES.nativeSqlImport && (
      <li>{t('development.database.platform.d1.native_transfer')}</li>
    )}
  </ul>
  {d1PlatformError && (
    <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">
      {d1PlatformError}
    </p>
  )}
  {D1_PLATFORM_CAPABILITIES.listDatabases && (
    <div className="space-y-2">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label={t('development.database.platform.d1.new_name')}>
            <Input
              aria-label={t('development.database.platform.d1.new_name')}
              value={newD1DatabaseName}
              onChange={(event) => setNewD1DatabaseName(event.target.value)}
              placeholder={t('development.database.platform.d1.new_name_placeholder')}
              spellCheck={false}
            />
          </Field>
        </div>
        {D1_PLATFORM_CAPABILITIES.createDatabase && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onCreate()}
            disabled={d1PlatformLoading || !newD1DatabaseName.trim()}
          >
            {t('development.database.platform.d1.create_action')}
          </Button>
        )}
      </div>
      {d1PlatformLoading && !d1DatabasePage ? (
        <p role="status" className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <Loader2 size={13} className="animate-spin" />{t('common.loading')}
        </p>
      ) : d1DatabasePage && d1DatabasePage.databases.length > 0 ? (
        <ul aria-label={t('development.database.platform.d1.databases_label')} className="space-y-1">
          {d1DatabasePage.databases.map((database) => (
            <li key={database.uuid} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{database.name}</span>
                <span className="block truncate font-mono text-[length:var(--text-10)] text-[var(--text-tertiary)]">{database.uuid}</span>
              </span>
              {D1_PLATFORM_CAPABILITIES.deleteDatabase && savedD1Connection && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t('development.database.platform.d1.delete_named', { name: database.name })}
                  className="text-[var(--danger)]"
                  onClick={() => onDelete(database)}
                  disabled={d1PlatformLoading}
                >
                  {t('common.delete')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.conn.no_databases')}</p>
      )}
      {d1DatabasePage && (
        <div className="flex items-center justify-between gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('development.database.platform.d1.previous_page')}
            onClick={() => onLoadDatabasePage(d1DatabasePage.pagination.page - 1)}
            disabled={d1PlatformLoading || d1DatabasePage.pagination.page <= 1}
          >
            ‹
          </Button>
          <span>
            {d1DatabasePage.pagination.page}
            {d1DatabasePage.pagination.totalPages ? ` / ${d1DatabasePage.pagination.totalPages}` : ''}
          </span>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('development.database.platform.d1.next_page')}
            onClick={() => onLoadDatabasePage(d1DatabasePage.pagination.page + 1)}
            disabled={d1PlatformLoading || Boolean(
              d1DatabasePage.pagination.totalPages
              && d1DatabasePage.pagination.page >= d1DatabasePage.pagination.totalPages
            )}
          >
            ›
          </Button>
        </div>
      )}
      {!savedD1Connection && (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.save_to_manage')}</p>
      )}
    </div>
  )}
  {D1_PLATFORM_CAPABILITIES.timeTravel && (
    <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
      <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.d1.time_travel')}</h4>
      {!savedD1Connection ? (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.save_to_time_travel')}</p>
      ) : (
        <>
          <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
            {t('development.database.platform.d1.retention')}
          </p>
          <Field label={t('development.database.platform.d1.timestamp')}>
            <Input
              aria-label={t('development.database.platform.d1.timestamp')}
              value={timeTravelTimestamp}
              onChange={(event) => setTimeTravelTimestamp(event.target.value)}
              placeholder={t('development.database.platform.d1.timestamp_placeholder')}
              spellCheck={false}
            />
          </Field>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onLoadDatabasePage(d1DatabasePage?.pagination.page ?? 1, true)}
            disabled={d1PlatformLoading}
          >
            {t('development.database.platform.d1.refresh_bookmark')}
          </Button>
          {timeTravelInfo && !timeTravelInfo.supported && (
            <p role="status" className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] text-[var(--warning)]">
              {timeTravelInfo.reason}
            </p>
          )}
          {timeTravelInfo?.supported && (
            <>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.storage_backend', { backend: timeTravelInfo.databaseVersion || 'production-compatible' })}</p>
              <Field label={t('development.database.platform.d1.bookmark')}>
                <Input
                  aria-label={t('development.database.platform.d1.bookmark')}
                  value={d1Bookmark}
                  onChange={(event) => setD1Bookmark(event.target.value)}
                  spellCheck={false}
                />
              </Field>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onRestore()}
                disabled={d1PlatformLoading || !d1Bookmark.trim()}
              >
                {t('development.database.platform.d1.restore_bookmark')}
              </Button>
            </>
          )}
          {restoreResult && (
            <p role="status" className="rounded-[var(--r-md)] border border-[var(--success)]/30 bg-[var(--success-soft)] p-2 text-[length:var(--text-11)] text-[var(--success)]">
              {t('development.database.platform.d1.restored', {
                bookmark: restoreResult.bookmark,
                previous: restoreResult.previousBookmark || t('development.database.platform.d1.not_returned'),
              })}
            </p>
          )}
        </>
      )}
    </div>
  )}
  {(D1_PLATFORM_CAPABILITIES.nativeSqlExport || D1_PLATFORM_CAPABILITIES.nativeSqlImport) && (
    <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
      <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.d1.native_title')}</h4>
      <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
        {t('development.database.platform.d1.native_description', { max: D1_NATIVE_IMPORT_MAX_BYTES })}
      </p>
      {!savedD1Connection ? (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.save_to_transfer')}</p>
      ) : (
        <>
          {D1_PLATFORM_CAPABILITIES.nativeSqlExport && (
            <div className="space-y-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onExport()}
                disabled={d1TransferBusy !== null}
              >
                {d1TransferBusy === 'export' && <Loader2 size={13} className="animate-spin" />}
                {t('development.database.platform.d1.export_native')}
              </Button>
              {nativeExport && (
                <a
                  href={nativeExport.signedUrl}
                  download={nativeExport.filename}
                  className="inline-flex min-h-9 items-center rounded-[var(--r-md)] border border-[var(--border-default)] px-3 text-[length:var(--text-12)] text-[var(--accent)] underline"
                >
                  {t('development.database.platform.d1.download_named', { name: nativeExport.filename })}
                </a>
              )}
            </div>
          )}
          {D1_PLATFORM_CAPABILITIES.nativeSqlImport && (
            <div className="space-y-2">
              <input
                ref={importFileInput}
                type="file"
                className="hidden"
                accept=".sql,text/plain"
                onChange={(event) => {
                  onChooseImport(event.target.files?.[0] ?? null)
                  event.target.value = ''
                }}
              />
              <Button variant="ghost" size="sm" onClick={() => importFileInput.current?.click()} disabled={d1TransferBusy !== null}>
                {nativeImportFile?.name || t('development.database.import.choose_file')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onImport()}
                disabled={d1TransferBusy !== null || !nativeImportFile}
              >
                {d1TransferBusy === 'import' && <Loader2 size={13} className="animate-spin" />}
                {t('development.database.platform.d1.import_native')}
              </Button>
              {nativeImportResult && (
                <p role="status" className="text-[length:var(--text-11)] text-[var(--success)]">
                  {t('development.database.platform.d1.imported', {
                    count: nativeImportResult.numQueries ?? 0,
                    bookmark: nativeImportResult.finalBookmark || t('development.database.platform.d1.not_returned'),
                  })}
                </p>
              )}
            </div>
          )}
          {d1TransferBusy && (
            <div className="space-y-1">
              <Button variant="ghost" size="sm" onClick={() => transferAbort.current?.abort()}>
                {t('common.cancel')}
              </Button>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.database.platform.d1.cancel_polling')}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  )}
</section>
  )
}
