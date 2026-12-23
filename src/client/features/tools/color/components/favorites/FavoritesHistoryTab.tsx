import { Clock, Copy, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../../../../components/primitives'
import { Tooltip, confirm } from '../../../../../components/overlay'
import { t } from '../../../../../lib/i18n'
import { useColorStudioStore } from '../../store'
import { LoadFailed } from './LoadFailed'

/** The recent colors tab: quick swatches and a guarded clear action. */
export function FavoritesHistoryTab() {
  const history = useColorStudioStore((s) => s.history)
  const isLoading = useColorStudioStore((s) => s.isLoadingHistory)
  const loadFailed = useColorStudioStore((s) => s.historyLoadFailed)
  const fetchHistory = useColorStudioStore((s) => s.fetchHistory)
  const clearHistory = useColorStudioStore((s) => s.clearHistory)
  const setCurrentHex = useColorStudioStore((s) => s.setCurrentHex)
  const copyColor = useColorStudioStore((s) => s.copyColor)

  const handleClear = async () => {
    if (
      !(await confirm({
        title: t('tools.color.favorites.confirm_clear_history_title'),
        description: t('tools.color.favorites.confirm_clear_history'),
        tone: 'danger',
        confirmLabel: t('tools.color.favorites.clear_history'),
      }))
    ) {
      return
    }
    await clearHistory()
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <span className="text-[length:var(--text-13)] text-[var(--text-secondary)]">
          {t('tools.color.favorites.history_desc', { count: history.length })}
        </span>
        {history.length > 0 && (
          <Button size="sm" variant="secondary" onClick={handleClear}>
            <Trash2 size={12} className="mr-1" />
            {t('tools.color.favorites.clear_history')}
          </Button>
        )}
      </div>

      {isLoading ? (
        <p className="py-16 text-center text-[length:var(--text-14)] text-[var(--text-tertiary)]">
          {t('tools.color.favorites.history_loading')}
        </p>
      ) : loadFailed ? (
        <LoadFailed onRetry={fetchHistory} message={t('tools.color.favorites.history_load_failed')} />
      ) : history.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center text-[var(--text-tertiary)]">
          <Clock size={32} className="mb-2 opacity-50" />
          <p className="text-[length:var(--text-14)]">{t('tools.color.favorites.history_empty')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
          {history.map((item) => (
            <div
              key={item.id}
              className="group flex flex-col items-center overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 transition-all hover:border-[var(--accent)]"
            >
              <button
                type="button"
                aria-label={t('tools.color.swatch.use', { hex: item.hex })}
                className="h-12 w-full rounded-[var(--r-xs)] cursor-pointer shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                style={{ backgroundColor: item.hex }}
                onClick={() => setCurrentHex(item.hex, 'history')}
              />
              <div className="mt-1.5 flex items-center justify-between w-full">
                <span className="font-mono text-[length:var(--text-11)] font-semibold text-[var(--text-primary)] uppercase">
                  {item.hex}
                </span>
                <Tooltip label={t('tools.color.studio.copy')}>
                  <IconButton
                    size="xs"
                    label={t('tools.color.common.copy')}
                    onClick={() => copyColor(item.hex, 'History')}
                  >
                    <Copy size={11} />
                  </IconButton>
                </Tooltip>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}