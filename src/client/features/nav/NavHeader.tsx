import { LayoutGrid, MoreHorizontal, PanelLeft, Plus, Rows3 } from 'lucide-react'
import { t } from '../../lib/i18n'
import { Button, IconButton, Kbd } from '../../components/primitives'
import { SyncBadge } from './nav-app-support'
import { NavSearchForm } from './NavSearchForm'
import { useNavApp } from './NavAppContext'

export function NavHeader() {
  const {
    sidebarHidden, setSidebarHidden, settings, sync, detailed, toggleCardStyle,
    openEditor, settingsAnchor, setSettingsMenuOpen, setMobileOpen,
  } = useNavApp()
  return (
    <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-2 sm:px-3">
      <div className="flex flex-wrap items-center gap-2">
        <IconButton label={t('nav.categories')} className="min-h-11 min-w-11 md:hidden" onClick={() => setMobileOpen(true)}><PanelLeft size={16} /></IconButton>
        {sidebarHidden && <IconButton label={t('nav.expand_sidebar')} className="hidden md:inline-flex" onClick={() => setSidebarHidden(false)}><PanelLeft size={16} /></IconButton>}
        <h1 className="min-w-0 max-w-[var(--nav-title-max-width)] truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{settings.display.navTitle || t('nav.title')}</h1>
        <NavSearchForm />
        <SyncBadge status={sync} />
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={detailed ? <Rows3 size={14} /> : <LayoutGrid size={14} />} onClick={toggleCardStyle} title={!detailed && settings.display.density === 'compact' ? t('nav.card_switch_detailed_hint') : t('nav.card_style')} aria-label={detailed ? t('nav.card_switch_simple') : t('nav.card_switch_detailed')}>{detailed ? t('nav.card_switch_simple') : t('nav.card_switch_detailed')}</Button>
          <Button size="sm" variant="primary" className="min-h-11 md:min-h-0" icon={<Plus size={14} />} trailing={<span className="hidden md:inline-flex"><Kbd keys={['n']} /></span>} onClick={() => openEditor()}>{t('nav.add')}</Button>
          <Button ref={settingsAnchor} size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={<MoreHorizontal size={14} />} onClick={() => setSettingsMenuOpen(true)}>{t('nav.more')}</Button>
        </div>
      </div>
    </header>
  )
}