import type { RefObject } from 'react'
import { FileCode2, Loader2, Upload } from 'lucide-react'
import { Field } from '../../../components/form'
import { t } from '../../../lib/i18n'
import type { LocalSqliteRecent } from './drivers'

type ConnectionSqliteSectionProps = {
  validatingFile: boolean
  file: File | null
  fileInput: RefObject<HTMLInputElement | null>
  recentLocalFiles: LocalSqliteRecent[]
  onOpenRecentLocal?: (id: string) => void
  chooseFile: (next: File | null, handle?: FileSystemFileHandle) => Promise<void>
  openFilePicker: () => Promise<void>
}

export function ConnectionSqliteSection({
  validatingFile, file, fileInput, recentLocalFiles, onOpenRecentLocal, chooseFile, openFilePicker,
}: ConnectionSqliteSectionProps) {
  return (
    <div className="space-y-3">
      <Field label={t('development.database.conn.sqlite_file')}>
        <button
          type="button"
          onClick={() => void openFilePicker()}
          disabled={validatingFile}
          className="flex min-h-20 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--r-md)] border border-dashed border-[var(--border-default)] px-3 py-3 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:cursor-wait"
        >
          {validatingFile ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
          {file ? file.name : t('development.database.conn.choose_file')}
        </button>
        <input
          ref={fileInput}
          type="file"
          className="hidden"
          accept=".db,.sqlite,.sqlite3,.db3"
          onChange={(event) => {
            void chooseFile(event.target.files?.[0] ?? null)
            event.target.value = ''
          }}
        />
      </Field>
      {recentLocalFiles.length > 0 && onOpenRecentLocal && (
        <div>
          <p className="mb-1 px-1 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]">
            {t('development.database.app.local_file')}
          </p>
          <ul className="space-y-0.5">
            {recentLocalFiles.map((recent) => (
              <li key={recent.id}>
                <button
                  type="button"
                  onClick={() => onOpenRecentLocal(recent.id)}
                  className="flex min-h-9 w-full items-center gap-2 rounded-[var(--r-md)] px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                >
                  <FileCode2 size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{recent.name}</span>
                    <span className="block truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {new Date(recent.updatedAt).toLocaleString()} · {recent.storage === 'opfs' ? 'OPFS' : 'File System Access'}
                    </span>
                  </span>
                  <span className="shrink-0 text-[length:var(--text-11)] text-[var(--accent)]">{t('common.open')}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
