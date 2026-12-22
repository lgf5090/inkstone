import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { compileQuery, queryMatches } from '../../lib/query-match'
import { t } from '../../lib/i18n'
import { usePinyinVersion } from '../../lib/pinyin'
import { IconButton } from '../../components/primitives'
import { Input } from '../../components/form'
import { categoryDisplayName } from './api'
import { CategoryRow } from './nav-app-support'
import { useNavApp } from './NavAppContext'

export function NavSidebarTree() {
  const {
    categories, counts, expanded, setExpanded, selectedCategory, selectedSubcategory,
    chooseCategory, categoryCount, isLocked, openCategoryMenu, setCategoryMenu,
    dragId, dropLinkIntoCategory,
  } = useNavApp()
  const pinyinVersion = usePinyinVersion()
  const [categoryFilter, setCategoryFilter] = useState('')
  const sidebarTree = useMemo(() => {
    const roots = categories.filter((category) => !category.parentId).sort((a, b) => a.sortOrder - b.sortOrder)
    const children = new Map<string, typeof categories>()
    for (const category of categories) {
      if (!category.parentId) continue
      const siblings = children.get(category.parentId) ?? []
      siblings.push(category)
      children.set(category.parentId, siblings)
    }
    for (const siblings of children.values()) siblings.sort((a, b) => a.sortOrder - b.sortOrder)
    const text = categoryFilter.trim()
    if (!text) return { roots, children, filtering: false }
    const compiled = compileQuery(text)
    const matches = (name: string): boolean => queryMatches(compiled, name) !== null
    const visibleRoots = roots.filter((root) => matches(root.name) || (children.get(root.id) ?? []).some((child) => matches(child.name)))
    const visibleChildren = new Map<string, typeof categories>()
    for (const root of visibleRoots) {
      const all = children.get(root.id) ?? []
      visibleChildren.set(root.id, matches(root.name) ? all : all.filter((child) => matches(child.name)))
    }
    return { roots: visibleRoots, children: visibleChildren, filtering: true }
  }, [categories, categoryFilter, pinyinVersion])
  return (
    <div className="flex min-h-full flex-col gap-0.5 p-2" onContextMenu={(event) => { if (event.target === event.currentTarget) openCategoryMenu(event, null) }}>
      <div className="relative mb-1">
        <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-quaternary)]" />
        <Input
          value={categoryFilter}
          onChange={(event) => setCategoryFilter(event.target.value)}
          placeholder={t('nav.category.filter')}
          aria-label={t('nav.category.filter')}
          className="pl-7 pr-7"
        />
        {categoryFilter && (
          <IconButton
            label={t('nav.search.clear')}
            size="xs"
            className="absolute right-0 top-1/2 -translate-y-1/2"
            onClick={() => setCategoryFilter('')}
          >
            <X size={12} />
          </IconButton>
        )}
      </div>
      <CategoryRow label={t('nav.all')} icon="layout-grid" count={counts.total} active={!selectedCategory} locked={false} onSelect={() => chooseCategory(null)} onContextMenu={(event) => openCategoryMenu(event, null)} onMenuAt={(point) => setCategoryMenu({ category: null, point })} />
      {sidebarTree.roots.length === 0 && sidebarTree.filtering && (
        <p className="px-2 py-3 text-center text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('nav.category.no_match')}</p>
      )}
      {sidebarTree.roots.map((root) => {
        const children = sidebarTree.children.get(root.id) ?? []
        const fullChildren = categories.filter((category) => category.parentId === root.id)
        const open = sidebarTree.filtering || expanded.has(root.id)
        return (
          <div key={root.id}>
            <CategoryRow
              label={categoryDisplayName(root.name, root.kind)}
              icon={root.icon}
              count={categoryCount(root)}
              active={selectedCategory === root.id && !selectedSubcategory}
              locked={isLocked(root)}
              hasChildren={!sidebarTree.filtering && fullChildren.length > 0}
              expanded={open}
              onToggle={() => setExpanded((current) => { const next = new Set(current); if (next.has(root.id)) next.delete(root.id); else next.add(root.id); return next })}
              onSelect={() => chooseCategory(root)}
              onContextMenu={(event) => openCategoryMenu(event, root)} onMenuAt={(point) => setCategoryMenu({ category: root, point })}
              onDragOver={(event) => { if (dragId) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
              onDropLink={(event) => dropLinkIntoCategory(event, root.id)}
            />
            {open && children.map((child) => (
              <div key={child.id} className="ml-[var(--nav-category-child-indent)] border-l border-[var(--border-subtle)]">
                <CategoryRow
                  label={categoryDisplayName(child.name, child.kind)}
                  icon={child.icon}
                  count={categoryCount(child)}
                  active={selectedSubcategory === child.id}
                  locked={isLocked(child)}
                  small
                  onSelect={() => chooseCategory(root, child.id)}
                  onContextMenu={(event) => openCategoryMenu(event, child)} onMenuAt={(point) => setCategoryMenu({ category: child, point })}
                  onDragOver={(event) => { if (dragId) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
                  onDropLink={(event) => dropLinkIntoCategory(event, child.id)}
                />
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}