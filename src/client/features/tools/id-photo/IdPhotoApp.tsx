import { useEffect, useRef, useState } from 'react'
import { usePathname, useSearch } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { idPhotoViewFromSearch, useToolsStore } from '../store'
import { useIdPhotoStore } from './store'
import { IdPhotoUploadCard } from './content/IdPhotoUploadCard'
import { IdPhotoOptionsPanel } from './options/IdPhotoOptionsPanel'
import { IdPhotoPreviewCard } from './preview/IdPhotoPreviewCard'
import { IdPhotoFullscreenModal } from './preview/IdPhotoFullscreenModal'
import { CustomSpecModal } from './specs/CustomSpecModal'
import { IdPhotoExportControls } from './export/IdPhotoExportControls'
import { IdPhotoComplianceView } from './compliance/IdPhotoComplianceView'
import { IdPhotoCompareView } from './compare/IdPhotoCompareView'
import { IdPhotoDraftNotice } from './draft/IdPhotoDraftNotice'
import { IdPhotoPrintView } from './print/IdPhotoPrintView'
import { IdPhotoBatchView } from './batch/IdPhotoBatchView'
import { IdPhotoSpecsView } from './specs/IdPhotoSpecsView'
import { IdPhotoHistoryView } from './history/IdPhotoHistoryView'
import { IdPhotoSettingsView } from './settings/IdPhotoSettingsView'

const WIDE_LAYOUT_MIN_WIDTH = 780

export function IdPhotoApp() {
  const activeIdPhotoView = useToolsStore((s) => s.activeIdPhotoView)
  const pathname = usePathname()
  const search = useSearch()
  const loadCustomSpecs = useIdPhotoStore((s) => s.loadCustomSpecs)
  const loadPreferences = useIdPhotoStore((s) => s.loadPreferences)
  const refreshDraftMeta = useIdPhotoStore((s) => s.refreshDraftMeta)

  useEffect(() => {
    if (!pathname.startsWith('/tools/id_photo')) return
    const nextView = idPhotoViewFromSearch(search) ?? 'studio'
    if (nextView !== useToolsStore.getState().activeIdPhotoView) {
      useToolsStore.getState().setActiveIdPhotoView(nextView)
    }
  }, [pathname, search])

  const rootRef = useRef<HTMLDivElement>(null)
  const [rootWidth, setRootWidth] = useState(0)
  const customSpecModalOpen = useIdPhotoStore((s) => s.customSpecModalOpen)
  const setCustomSpecModalOpen = useIdPhotoStore((s) => s.setCustomSpecModalOpen)

  useEffect(() => {
    const node = rootRef.current
    if (!node) return
    const measure = () => {
      const width = node.getBoundingClientRect().width
      if (width > 0) setRootWidth(width)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? node.getBoundingClientRect().width
      if (width > 0) setRootWidth(width)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const availableWidth =
    rootWidth > 0 ? rootWidth : typeof window !== 'undefined' ? window.innerWidth : WIDE_LAYOUT_MIN_WIDTH
  const isWide = availableWidth >= WIDE_LAYOUT_MIN_WIDTH

  useEffect(() => {
    refreshDraftMeta()
    const boot = async () => {
      const specsLoad = loadCustomSpecs().catch(() => {
        useUi.getState().toast({ title: t('tools.id_photo.specs.load_failed'), tone: 'danger' })
      })
      const preferencesLoad = loadPreferences().catch(() => {
        useUi.getState().toast({ title: t('tools.id_photo.settings.load_failed'), tone: 'danger' })
      })
      await Promise.all([specsLoad, preferencesLoad])
    }
    void boot()
  }, [loadCustomSpecs, loadPreferences, refreshDraftMeta])

  return (
    <div
      ref={rootRef}
      data-testid="id-photo-app-root"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      {activeIdPhotoView === 'studio' && isWide && (
        <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[1440px] flex-row items-start gap-4 p-6 xl:gap-6">
            <div className="flex min-w-0 flex-1 flex-col gap-4">
              <IdPhotoUploadCard />
              <IdPhotoOptionsPanel />
            </div>

            <aside className="flex w-[clamp(360px,34%,500px)] shrink-0 flex-col gap-4">
              <IdPhotoPreviewCard />
              <IdPhotoExportControls />
              <IdPhotoDraftNotice />
            </aside>
          </div>
        </div>
      )}

      {activeIdPhotoView === 'studio' && !isWide && (
        <div className="flex h-full min-h-0 w-full flex-col gap-4 overflow-y-auto p-3 sm:p-4">
          <IdPhotoUploadCard />
          <IdPhotoPreviewCard />
          <IdPhotoOptionsPanel />
          <IdPhotoExportControls />
          <IdPhotoDraftNotice />
        </div>
      )}

      {activeIdPhotoView === 'compliance' && <IdPhotoComplianceView />}
      {activeIdPhotoView === 'compare' && <IdPhotoCompareView />}
      {activeIdPhotoView === 'print' && <IdPhotoPrintView />}
      {activeIdPhotoView === 'batch' && <IdPhotoBatchView />}
      {activeIdPhotoView === 'specs' && <IdPhotoSpecsView />}
      {activeIdPhotoView === 'history' && <IdPhotoHistoryView />}
      {activeIdPhotoView === 'settings' && <IdPhotoSettingsView />}

      <IdPhotoFullscreenModal />
      <CustomSpecModal
        open={customSpecModalOpen}
        onClose={() => setCustomSpecModalOpen(false)}
      />
    </div>
  )
}
