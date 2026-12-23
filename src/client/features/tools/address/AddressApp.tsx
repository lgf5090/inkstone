import { useEffect } from 'react'
import { useToolsStore, addressViewFromSearch } from '../store'
import { useSearch } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { addressApi } from './api'
import { useAddressStore } from './store'
import { GeneratorView } from './views/GeneratorView'
import { FavoritesView } from './views/FavoritesView'
import { HistoryView } from './views/HistoryView'
import { BatchView } from './views/BatchView'
import { SettingsView } from './views/SettingsView'

export function AddressApp() {
  const activeView = useToolsStore((s) => s.activeAddressView)
  const search = useSearch()

  const applySettings = useAddressStore((s) => s.applySettings)
  const settingsLoaded = useAddressStore((s) => s.settingsLoaded)
  const settingsReloadKey = useAddressStore((s) => s.settingsReloadKey)
  const setSettingsLoadFailed = useAddressStore((s) => s.setSettingsLoadFailed)

  useEffect(() => {
    const fromSearch = addressViewFromSearch(search)
    if (fromSearch && fromSearch !== useToolsStore.getState().activeAddressView) {
      useToolsStore.getState().setActiveAddressView(fromSearch)
    }
  }, [search])

  useEffect(() => {
    if (settingsLoaded) return
    let cancelled = false
    addressApi
      .getSettings()
      .then((settings) => {
        if (!cancelled) applySettings(settings)
      })
      .catch(() => {
        if (!cancelled) {
          setSettingsLoadFailed(true)
          useUi.getState().toast({ title: t('tools.address.settings.load_failed'), tone: 'danger' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [applySettings, setSettingsLoadFailed, settingsLoaded, settingsReloadKey])

  useEffect(() => {
    return () => {
      void useAddressStore.getState().flushHistory()
    }
  }, [])

  return (
    <div
      data-testid="address-app-root"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      {activeView === 'generator' && <GeneratorView />}
      {activeView === 'favorites' && <FavoritesView />}
      {activeView === 'history' && <HistoryView />}
      {activeView === 'batch' && <BatchView />}
      {activeView === 'settings' && <SettingsView />}
    </div>
  )
}
