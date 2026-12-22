import { Bot, Cloud, Copy, FolderCog, Settings, Trash2, Unplug, Upload } from 'lucide-react'
import { t } from '../../lib/i18n'
import { Drawer, Menu } from '../../components/overlay'
import { NavBackupModal } from './NavBackupPanel'
import { CategoryManagerModal, UnlockModal } from './NavCategories'
import { LinkCheckerModal } from './NavChecker'
import { NavDuplicatesModal } from './NavDuplicatesModal'
import { ImportExportModal, QrModal } from './NavImport'
import { NavLinkEditor } from './NavLinkEditor'
import { NavSettingsModal } from './NavSettings'
import { NavArchiveModal } from './NavArchiveModal'
import { NavTrashModal } from './NavTrashModal'
import { NavSidebarTree } from './NavSidebarTree'
import { useNavStore } from './nav-store'
import { useNavApp } from './NavAppContext'

export function NavModals() {
  const {
    mobileOpen, setMobileOpen, editor, setEditor, categoryManagerOpen, closeCategoryManager,
    categoryManagerTarget, unlockCategory, setUnlockCategory, selectCategory, checkerOpen,
    setCheckerOpen, openEditor, duplicatesOpen, setDuplicatesOpen, trashOpen, setTrashOpen,
    archiveLink, setArchiveLink, importOpen, setImportOpen, qr, setQr, settingsOpen,
    setSettingsOpen, backupOpen, setBackupOpen, settingsAnchor, settingsMenuOpen,
    setSettingsMenuOpen, openCategoryManager, assistantDockOpen, setAssistantDock,
    context, menuLink, setMenuLink, menuItems, categoryMenu, setCategoryMenu, categoryMenuItemsFor,
  } = useNavApp()
  return (
    <>
      <Drawer open={mobileOpen} onClose={() => setMobileOpen(false)} side="left" width={300} title={t('nav.categories')} bodyClassName="nav-surface" className="nav-surface">
        <NavSidebarTree />
      </Drawer>

      <NavLinkEditor
        open={editor.open}
        link={editor.link}
        initial={editor.initial}
        defaultCategoryId={editor.defaultCategoryId}
        onClose={() => setEditor({ open: false, link: null, initial: null })}
      />
      <CategoryManagerModal open={categoryManagerOpen} onClose={closeCategoryManager} initialEditId={categoryManagerTarget?.editId ?? null} initialParentId={categoryManagerTarget?.parentId} initialDeleteId={categoryManagerTarget?.deleteId ?? null} />
      <UnlockModal
        category={unlockCategory}
        onClose={() => {
          const locked = unlockCategory
          setUnlockCategory(null)
          if (locked && useNavStore.getState().unlocks[locked.id]) {
            if (locked.parentId) selectCategory(locked.parentId, locked.id)
            else selectCategory(locked.id, null)
          }
        }}
      />
      <LinkCheckerModal open={checkerOpen} onClose={() => setCheckerOpen(false)} onEditLink={(link) => { setCheckerOpen(false); openEditor(link) }} />
      <NavDuplicatesModal open={duplicatesOpen} onClose={() => setDuplicatesOpen(false)} />
      <NavTrashModal open={trashOpen} onClose={() => setTrashOpen(false)} />
      <NavArchiveModal link={archiveLink} onClose={() => setArchiveLink(null)} />
      <ImportExportModal open={importOpen} onClose={() => setImportOpen(false)} />
      <QrModal open={Boolean(qr)} onClose={() => setQr(null)} url={qr?.url ?? ''} title={qr?.title ?? ''} />
      <NavSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <NavBackupModal open={backupOpen} onClose={() => setBackupOpen(false)} />

      <Menu
        anchor={settingsAnchor}
        open={settingsMenuOpen}
        onClose={() => setSettingsMenuOpen(false)}
        items={[
          { id: 'categories', label: t('nav.category_manager'), icon: <FolderCog size={13} />, onSelect: () => openCategoryManager() },
          { id: 'import', label: t('nav.import_export'), icon: <Upload size={13} />, onSelect: () => setImportOpen(true) },
          { id: 'checker', label: t('nav.checker'), icon: <Unplug size={13} />, onSelect: () => setCheckerOpen(true) },
          { id: 'duplicates', label: t('nav.duplicates.title'), icon: <Copy size={13} />, onSelect: () => setDuplicatesOpen(true) },
          { id: 'trash', label: t('nav.trash.title'), icon: <Trash2 size={13} />, onSelect: () => setTrashOpen(true) },
          { id: 'webdav', label: t('nav.backup.title'), icon: <Cloud size={13} />, onSelect: () => setBackupOpen(true) },
          { id: 'ai', label: t('nav.ai.open'), icon: <Bot size={13} />, onSelect: () => setAssistantDock(!assistantDockOpen) },
          { id: 'settings', label: t('nav.settings'), icon: <Settings size={13} />, separatorBefore: true, onSelect: () => setSettingsOpen(true) },
        ]}
        align="end"
        width={210}
        label={t('nav.more')}
        className="nav-surface"
      />
      <Menu
        anchor={context.point ?? { x: 0, y: 0 }}
        open={Boolean(context.point && menuLink)}
        onClose={() => { context.close(); setMenuLink(null) }}
        items={menuItems}
        width={200}
        label={t('nav.more')}
        className="nav-surface"
      />
      <Menu
        anchor={categoryMenu?.point ?? { x: 0, y: 0 }}
        open={Boolean(categoryMenu)}
        onClose={() => setCategoryMenu(null)}
        items={categoryMenu ? categoryMenuItemsFor(categoryMenu.category) : []}
        width={220}
        label={t('nav.categories')}
        className="nav-surface"
      />
    </>
  )
}