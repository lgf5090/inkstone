import { useEffect, useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import { Button } from '../../../../components/primitives'
import { Segmented } from '../../../../components/form'
import { Tooltip } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useColorStudioStore } from '../store'
import { useUi } from '../../../../store/ui'
import { EditFavoriteModal } from '../components/modals/EditFavoriteModal'
import { EditPaletteModal } from '../components/modals/EditPaletteModal'
import { FavoritesColorsTab } from '../components/favorites/FavoritesColorsTab'
import { FavoritesPalettesTab } from '../components/favorites/FavoritesPalettesTab'
import { FavoritesHistoryTab } from '../components/favorites/FavoritesHistoryTab'

type FavoritesSubTab = 'colors' | 'palettes' | 'history'

/** The saved collections shell: header, tab switcher, backup actions and the active tab. */
export function FavoritesView() {
  const [activeTab, setActiveTab] = useState<FavoritesSubTab>('colors')

  const favorites = useColorStudioStore((s) => s.favorites)
  const palettes = useColorStudioStore((s) => s.palettes)
  const history = useColorStudioStore((s) => s.history)

  const fetchFavorites = useColorStudioStore((s) => s.fetchFavorites)
  const fetchPalettes = useColorStudioStore((s) => s.fetchPalettes)
  const fetchHistory = useColorStudioStore((s) => s.fetchHistory)

  const exportBackup = useColorStudioStore((s) => s.exportBackup)
  const importBackup = useColorStudioStore((s) => s.importBackup)
  const backupImportProgress = useColorStudioStore((s) => s.backupImportProgress)
  const backupInputRef = useRef<HTMLInputElement | null>(null)

  const readBackupFile = (file: File) => {
    const reader = new FileReader()
    reader.onload = async () => {
      const text = typeof reader.result === 'string' ? reader.result : ''
      try {
        const result = await importBackup(text)
        const title =
          result.failed > 0
            ? t('tools.color.backup.imported_with_failures', result)
            : t('tools.color.backup.imported', result)
        useUi.getState().toast({ title, tone: result.failed > 0 ? 'warning' : 'success' })
      } catch (e: unknown) {
        const err = e as Error
        useUi.getState().toast({ title: err.message || t('tools.color.backup.rejected'), tone: 'danger' })
      }
    }
    reader.onerror = () => {
      useUi.getState().toast({ title: t('tools.color.backup.rejected'), tone: 'danger' })
    }
    reader.readAsText(file)
  }

  useEffect(() => {
    fetchFavorites()
    fetchPalettes()
    fetchHistory()
  }, [fetchFavorites, fetchPalettes, fetchHistory])

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6 space-y-6 bg-[var(--bg-base)]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-[length:var(--text-18)] font-bold text-[var(--text-primary)]">
            {t('tools.color.favorites.title')}
          </h2>
          <p className="mt-1 text-[length:var(--text-13)] text-[var(--text-secondary)]">
            {t('tools.color.favorites.subtitle')}
          </p>
        </div>

        {/* Tab switcher */}
        <Segmented
          size="sm"
          label={t('tools.color.favorites.title')}
          value={activeTab}
          onChange={setActiveTab}
          options={[
            { value: 'colors' as const, label: `${t('tools.color.favorites.tab_colors')} (${favorites.length})` },
            { value: 'palettes' as const, label: `${t('tools.color.favorites.tab_palettes')} (${palettes.length})` },
            { value: 'history' as const, label: `${t('tools.color.favorites.tab_history')} (${history.length})` },
          ]}
        />
      </div>

      {/* A favourite is the only copy of itself, so the panel has to be able to hand it over. */}
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip label={t('tools.color.backup.export_hint')}>
          <Button size="sm" variant="secondary" onClick={exportBackup}>
            <Download size={14} className="mr-1.5" />
            {t('tools.color.backup.export')}
          </Button>
        </Tooltip>
        <Tooltip label={t('tools.color.backup.import_hint')}>
          <Button
            size="sm"
            variant="secondary"
            disabled={backupImportProgress !== null}
            onClick={() => backupInputRef.current?.click()}
          >
            <Upload size={14} className="mr-1.5" />
            {t('tools.color.backup.import')}
          </Button>
        </Tooltip>
        {backupImportProgress && backupImportProgress.total > 0 && (
          <span role="status" className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.color.backup.importing', backupImportProgress)}
          </span>
        )}
        <input
          ref={backupInputRef}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) readBackupFile(file)
            e.target.value = ''
          }}
        />
      </div>

      {/* The editors are reached only from these cards, so they live with the panel that opens them. */}
      <EditFavoriteModal />
      <EditPaletteModal />

      {activeTab === 'colors' && <FavoritesColorsTab />}
      {activeTab === 'palettes' && <FavoritesPalettesTab />}
      {activeTab === 'history' && <FavoritesHistoryTab />}
    </div>
  )
}