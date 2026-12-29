import { GripVertical, History, List, Lock, Pin, Plus, TrendingUp, Upload } from 'lucide-react'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { Button } from '../../components/primitives'
import { Segmented } from '../../components/form'
import { Empty, LoadingBlock } from '../../components/feedback'
import { AssistantDock } from "@/features/chat/index"
import { categoryDisplayName } from './api'
import { NavIcon } from './nav-icons'
import { LinkCard } from './NavLinkCard'
import { NavLinkGrid } from './NavLinkGrid'
import { cardGridClass, SectionTitle } from './nav-app-support'
import { useNavApp } from './NavAppContext'
import { useNavSearch } from './useNavSearch'

export function NavResults() {
  const {
    categories, settings, detailed, mainRef, selectedLinks, sortingPinned, setSortingPinned,
    sortingNormal, setSortingNormal, toggleLinkSelection, recordOpen, openEditor, removeLink,
    openMenu, moveWithin, dropOn, setDragId, setImportOpen, assistantDockOpen, rootScope, loadMoreRef,
    setRootScope, selectCategory, chooseCategory, categoryCount, isLocked,
    selectedSubcategory,
  } = useNavApp()
  const {
    paged, remoteFilter, searchFilterActive, searchError, remoteNextOffset, loadMoreSearch, setSearchAttempt,
    searchLoading, remoteLinks, pinned, displayPinnedTotal, canSortPinned, hasMorePinned,
    pageKey, displayNormalTotal, canSortNormal, normal, hasMoreNormal, normalScopeId,
    advancePinned, advanceNormal, pageLoading, subcategories, selectedRoot, showSmart,
    recent, frequent, navContext,
  } = useNavSearch()
  const selectedSub = selectedSubcategory ? categories.find((category) => category.id === selectedSubcategory) : undefined
  const normalTitle = selectedSub ? categoryDisplayName(selectedSub.name, selectedSub.kind) : selectedRoot?.name ? categoryDisplayName(selectedRoot.name, selectedRoot.kind) : t('nav.all')
  const pinnedIds = new Set(pinned.map((link) => link.id))
  const recentVisible = recent.filter((link) => !pinnedIds.has(link.id))
  const recentIds = new Set(recentVisible.map((link) => link.id))
  const frequentVisible = frequent.filter(({ link }) => !pinnedIds.has(link.id) && !recentIds.has(link.id))
  return (
    <>
      <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-3">
        {subcategories.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] pb-2">
            <Segmented
              size="sm"
              label={t('nav.category.scope')}
              value={rootScope}
              onChange={(value) => { setRootScope(value as 'all' | 'self'); selectCategory(selectedRoot!.id, null) }}
              options={[{ value: 'all', label: t('nav.category.scope_all') }, { value: 'self', label: t('nav.category.scope_self') }]}
            />
            <Button variant={!selectedSubcategory ? 'secondary' : 'subtle'} size="sm" aria-current={!selectedSubcategory ? 'true' : undefined} onClick={() => selectCategory(selectedRoot!.id, null)} className={cn('min-h-11 rounded-full px-2.5 py-1 text-[length:var(--text-11-5)] md:min-h-0', !selectedSubcategory ? 'border-transparent bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)]' : '')}>
              {t('nav.all')}<span className="ml-1 opacity-70">{categoryCount(selectedRoot!) ?? '—'}</span>
            </Button>
            {subcategories.map((sub) => (
              <Button key={sub.id} variant={selectedSubcategory === sub.id ? 'secondary' : 'subtle'} size="sm" aria-current={selectedSubcategory === sub.id ? 'true' : undefined} onClick={() => chooseCategory(selectedRoot, sub.id)} className={cn('flex min-h-11 items-center gap-1 rounded-full px-2.5 py-1 text-[length:var(--text-11-5)] md:min-h-0', selectedSubcategory === sub.id ? 'border-transparent bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)]' : '')}>
                <NavIcon name={sub.icon} size={12} />{categoryDisplayName(sub.name, sub.kind)}{isLocked(sub) && <Lock size={10} className="text-[var(--warning)]" aria-label={t('nav.locked')} role="img" />}<span className="opacity-70">{categoryCount(sub) ?? '—'}</span>
              </Button>
            ))}
          </div>
        )}

        {showSmart && recentVisible.length > 0 && (
          <section className="mb-5">
            <SectionTitle icon={<History size={14} />} title={t('nav.recent')} count={recentVisible.length} />
            <div className={cardGridClass(detailed)}>
              {recentVisible.map((link) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} sorting={false} hidePinnedBadge onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={() => {}} onDropOn={() => {}} />)}
            </div>
          </section>
        )}
        {showSmart && frequentVisible.length > 0 && (
          <section className="mb-5">
            <SectionTitle icon={<TrendingUp size={14} />} title={t('nav.frequent')} count={frequentVisible.length} />
            <div className={cardGridClass(detailed)}>
              {frequentVisible.map(({ link, count }) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} visitCount={count} sorting={false} hidePinnedBadge onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={() => {}} onDropOn={() => {}} />)}
            </div>
          </section>
        )}

        {paged && remoteFilter && searchError && (
          <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            <span>{searchError}</span>
            <Button size="sm" variant="ghost" onClick={() => remoteNextOffset !== null ? void loadMoreSearch() : setSearchAttempt((value) => value + 1)}>{t('common.retry')}</Button>
          </div>
        )}
        {paged && remoteFilter && searchLoading && remoteLinks.length === 0 && <LoadingBlock label={t('common.loading')} />}

        {pinned.length > 0 && (
          <section className="mb-5">
            <SectionTitle
              icon={<Pin size={14} />}
              title={t('nav.pinned')}
              count={displayPinnedTotal}
              action={canSortPinned ? <Button size="sm" variant={sortingPinned ? 'primary' : 'ghost'} icon={<GripVertical size={13} />} onClick={() => setSortingPinned(!sortingPinned)}>{sortingPinned ? t('nav.sort_done') : t('nav.sort')}</Button> : undefined}
            />
            <NavLinkGrid
              links={pinned}
              detailed={detailed}
              sorting={sortingPinned}
              layout={settings.display.layout}
              columns={settings.display.columns}
              resetKey={`pinned:${pageKey}`}
              label={t('nav.pinned')}
              scrollRootRef={mainRef}
              renderLink={(link, virtualized) => <LinkCard key={link.id} link={link} detailed={detailed} virtualized={virtualized} openInNewTab={settings.display.openInNewTab} sorting={sortingPinned} selected={selectedLinks.has(link.id)} onSelect={toggleLinkSelection} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={(item, direction, trigger) => void moveWithin(pinned, item, direction, null, trigger)} onDropOn={(target) => dropOn(pinned, target, null)} onDragStart={(item) => setDragId(item.id)} onDragEnd={() => setDragId(null)} />}
            />
            {hasMorePinned && (
              <div className="mt-3 flex justify-center">
                <Button size="sm" variant="secondary" loading={pageLoading} onClick={advancePinned}>
                  {t('nav.load_more', { shown: pinned.length, total: displayPinnedTotal })}
                </Button>
              </div>
            )}
          </section>
        )}

        <section>
          <SectionTitle
            icon={<List size={14} />}
            title={normalTitle}
            count={displayNormalTotal}
            action={canSortNormal ? <Button size="sm" variant={sortingNormal ? 'primary' : 'ghost'} icon={<GripVertical size={13} />} onClick={() => setSortingNormal(!sortingNormal)}>{sortingNormal ? t('nav.sort_done') : t('nav.sort')}</Button> : undefined}
          />
          {normal.length === 0 && !hasMoreNormal && pinned.length > 0 ? (
            <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] px-3 py-5 text-center text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('nav.empty.no_more')}</p>
          ) : normal.length === 0 && !hasMoreNormal ? (
            <Empty art="folder" title={searchFilterActive ? t('nav.empty_search.title') : t('nav.empty.title')} description={searchFilterActive ? t('nav.empty_search.description') : t('nav.empty.description')} action={!searchFilterActive ? <div className="flex flex-wrap justify-center gap-2"><Button icon={<Plus size={13} />} onClick={() => openEditor()}>{t('nav.add')}</Button><Button variant="secondary" icon={<Upload size={13} />} onClick={() => setImportOpen(true)}>{t('nav.import_short')}</Button></div> : undefined} />
          ) : (
            <>
              <NavLinkGrid
                links={normal}
                detailed={detailed}
                sorting={sortingNormal}
                layout={settings.display.layout}
                columns={settings.display.columns}
                resetKey={`normal:${pageKey}`}
                label={normalTitle}
                scrollRootRef={mainRef}
                renderLink={(link, virtualized) => <LinkCard key={link.id} link={link} detailed={detailed} virtualized={virtualized} openInNewTab={settings.display.openInNewTab} sorting={sortingNormal} selected={selectedLinks.has(link.id)} onSelect={toggleLinkSelection} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={(item, direction, trigger) => void moveWithin(normal, item, direction, normalScopeId, trigger)} onDropOn={(target) => dropOn(normal, target, normalScopeId)} onDragStart={(item) => setDragId(item.id)} onDragEnd={() => setDragId(null)} />}
              />
              {hasMoreNormal && (
                <div ref={loadMoreRef} className="mt-3 flex justify-center">
                  <Button size="sm" variant="secondary" loading={pageLoading} onClick={advanceNormal}>
                    {t('nav.load_more', { shown: normal.length, total: displayNormalTotal })}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      </main>
      {assistantDockOpen && <AssistantDock surface="nav" nav={navContext} />}
    </>
  )
}