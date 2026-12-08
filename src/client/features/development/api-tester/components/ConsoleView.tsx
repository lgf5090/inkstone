import { useMemo } from 'react'
import { t } from '../../../../lib/i18n'
import type { ScriptLog } from '../lib/script-vm'

const LEVEL_CLASS: Record<ScriptLog['level'], string> = {
  log: 'text-[var(--text-secondary)]',
  info: 'text-[var(--text-primary)]',
  warn: 'text-[var(--warning)]',
  error: 'text-[var(--danger)]',
  debug: 'text-[var(--text-tertiary)]',
}

/** What a script wrote to `console`, in the order the sandbox recorded it. */
export function ConsoleView({ logs, truncated }: { logs: ScriptLog[]; truncated: boolean }) {
  const levelLabels = useMemo(
    () => ({
      log: t('development.apitester.console_level_log'),
      info: t('development.apitester.console_level_info'),
      warn: t('development.apitester.console_level_warn'),
      error: t('development.apitester.console_level_error'),
      debug: t('development.apitester.console_level_debug'),
    }),
    [],
  )

  return (
    <div className="h-full overflow-y-auto overscroll-contain p-2 font-mono text-[length:var(--text-11)]" data-slot="api-tester-console">
      <ol className="space-y-1">
        {logs.map((entry, index) => (
          <li key={`${entry.level}-${index}`} className="flex gap-2 border-b border-[var(--border-subtle)] pb-1">
            <span className="w-12 shrink-0 text-[length:var(--text-10-5)] uppercase text-[var(--text-tertiary)]">
              {levelLabels[entry.level]}
            </span>
            <span className={`min-w-0 whitespace-pre-wrap break-all ${LEVEL_CLASS[entry.level]}`}>
              {entry.message}
            </span>
          </li>
        ))}
      </ol>
      {truncated && (
        <p role="status" className="mt-2 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
          {t('development.apitester.console_truncated')}
        </p>
      )}
    </div>
  )
}
