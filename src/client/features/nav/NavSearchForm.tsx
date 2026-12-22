import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { FolderCog, Search } from 'lucide-react'
import { compileQuery, queryMatches } from '../../lib/query-match'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { isImeComposing } from '../../lib/ime'
import { usePinyinVersion } from '../../lib/pinyin'
import { Button, Kbd } from '../../components/primitives'
import { Segmented, Select } from '../../components/form'
import { FilterInput } from '../../components/FilterInput'
import { SelectMenu } from '../../components/select-menu'
import { useClickOutside } from '../../components/overlay'
import { buildSearchUrl, linkMatchesQuery } from '@shared/nav/model'
import { categoryDisplayName } from './api'
import { navErrorToast } from './errors'
import { useUi } from '../../store/ui'
import { useNavStore } from './nav-store'
import { useNavApp, useNavFilter } from './NavAppContext'
import type { SearchSuggestion } from './nav-app-support'

export function NavSearchForm() {
  const { categories, links, settings, tags, activeSearchSource, searchRef, chooseCategory } = useNavApp()
  const { tagFilter, setTagFilter } = useNavFilter()
  const query = useNavStore((state) => state.query)
  const setQuery = useNavStore((state) => state.setQuery)
  const saveSearch = useNavStore((state) => state.saveSearch)
  const toast = useUi((state) => state.toast)
  const pinyinVersion = usePinyinVersion()
  const deferredQuery = useDeferredValue(query)
  const compiledQuery = useMemo(() => compileQuery(deferredQuery), [deferredQuery])
  const searchContainerRef = useRef<HTMLDivElement>(null)
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [suggestionIndex, setSuggestionIndex] = useState(-1)

  const suggestions = useMemo(() => {
    const text = query.trim()
    if (!text || text.startsWith('!') || text.startsWith('/')) return []
    const compiled = compileQuery(text)
    if (compiled.error) return []
    const categoryMatches: SearchSuggestion[] = categories
      .filter((category) => queryMatches(compiled, categoryDisplayName(category.name, category.kind)) !== null)
      .slice(0, 4)
      .map((category) => ({
        id: `category:${category.id}`,
        label: categoryDisplayName(category.name, category.kind),
        kind: 'category',
        categoryId: category.parentId ?? category.id,
        subcategoryId: category.parentId ? category.id : null,
        query: '',
      }))
    const linkMatches: SearchSuggestion[] = links
      .filter((link) => queryMatches(compiled, link.title) !== null || linkMatchesQuery(link, text))
      .slice(0, 6)
      .map((link) => ({ id: `link:${link.id}`, label: link.title, kind: 'link', categoryId: link.categoryId, subcategoryId: null, query: link.title }))
    return [...categoryMatches, ...linkMatches].slice(0, 8)
  }, [query, categories, links, pinyinVersion])

  useClickOutside([searchContainerRef], suggestionsOpen, () => {
    setSuggestionsOpen(false)
    setSuggestionIndex(-1)
  })

  useEffect(() => {
    setSuggestionIndex(-1)
    if (suggestions.length === 0) setSuggestionsOpen(false)
  }, [query, suggestions.length])

  function applySuggestion(suggestion: SearchSuggestion): void {
    if (suggestion.kind === 'category') {
      chooseCategory(categories.find((category) => category.id === suggestion.categoryId) ?? null, suggestion.subcategoryId)
      setQuery('')
    } else setQuery(suggestion.query)
    setSuggestionIndex(-1)
    setSuggestionsOpen(false)
  }

  function handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (isImeComposing(event)) return
    if (event.key === 'Escape' && suggestionsOpen) {
      event.preventDefault()
      setSuggestionIndex(-1)
      setSuggestionsOpen(false)
      return
    }
    if (!suggestions.length) return
    if (!suggestionsOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setSuggestionsOpen(true)
        setSuggestionIndex(event.key === 'ArrowDown' ? 0 : suggestions.length - 1)
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setSuggestionIndex((current) => (current + step + suggestions.length) % suggestions.length)
      return
    }
    if (event.key === 'Enter' && suggestionIndex >= 0) {
      event.preventDefault()
      applySuggestion(suggestions[suggestionIndex]!)
    }
  }

  async function submitSearch(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    setSuggestionsOpen(false)
    const text = query.trim()
    if (!text) return
    const bang = /^!([^\s]+)\s+(.+)$/.exec(text)
    if (!bang && settings.search.mode !== 'external') return
    const source = bang
      ? settings.search.sources.find((item) => item.enabled && (item.id === bang[1] || item.name.toLowerCase() === bang[1]!.toLowerCase()))
      : activeSearchSource
    if (!source) {
      toast({ title: t('nav.search.no_source'), tone: 'warning' })
      return
    }
    const target = buildSearchUrl(source, bang?.[2] ?? text)
    if (target) window.open(target, '_blank', 'noopener,noreferrer')
  }

  function changeMode(mode: 'internal' | 'external'): void {
    const next = { ...settings.search, mode, selectedSourceId: settings.search.selectedSourceId ?? settings.search.sources.find((source) => source.enabled)?.id ?? null }
    void saveSearch(next).catch((reason) => toast({ ...navErrorToast(reason), tone: 'danger' }))
  }

  function changeEngine(id: string): void {
    void saveSearch({ ...settings.search, selectedSourceId: id || null }).catch((reason) => toast({ ...navErrorToast(reason), tone: 'danger' }))
  }

  return (
    <form onSubmit={(event) => void submitSearch(event)} className="flex min-w-[var(--nav-search-min-width)] flex-1 flex-wrap items-center gap-1.5">
      {/* Named for what it actually switches: which search Enter submits to. Filtering the list is
          always on, so the old pair read as a scope filter over the bookmarks themselves. */}
      <Segmented size="sm" value={settings.search.mode} onChange={(value) => changeMode(value as 'internal' | 'external')} options={[{ value: 'internal', label: t('nav.search.internal') }, { value: 'external', label: t('nav.search.external') }]} label={t('nav.settings.mode')} />
      {settings.search.mode === 'external' && (
        <SelectMenu
          size="sm"
          label={t('nav.search.engine')}
          value={activeSearchSource?.id ?? ''}
          options={settings.search.sources.filter((source) => source.enabled).map((source) => ({ value: source.id, label: source.name }))}
          onChange={changeEngine}
          placeholder={t('nav.search.engine')}
          className="max-w-[var(--nav-engine-max-width)]"
        />
      )}
      {tags.length > 0 && (
        <Select
          aria-label={t('nav.tags.filter')}
          value={tagFilter ?? ''}
          onChange={(event) => setTagFilter(event.target.value || null)}
          className="max-w-[var(--nav-tag-filter-max-width)]"
        >
          <option value="">{t('nav.tags.all')}</option>
          {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
        </Select>
      )}
      <div
        ref={searchContainerRef}
        className="relative min-w-[var(--nav-search-field-min-width)] flex-1"
        onFocus={() => { if (suggestions.length > 0) setSuggestionsOpen(true) }}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
          setSuggestionsOpen(false)
          setSuggestionIndex(-1)
        }}
      >
        <FilterInput
          inputRef={searchRef}
          value={query}
          onChange={(value) => { setQuery(value); setSuggestionsOpen(Boolean(value.trim())) }}
          onKeyDown={handleSearchKeyDown}
          query={compiledQuery}
          label={t('nav.search.placeholder')}
          placeholder={activeSearchSource && settings.search.mode === 'external' ? t('nav.search.use_engine', { name: activeSearchSource.name }) : t('nav.search.placeholder')}
          size="panel"
          className="mt-0 w-full"
          role="combobox"
          aria-expanded={suggestionsOpen && suggestions.length > 0}
          aria-controls={suggestionsOpen && suggestions.length > 0 ? 'nav-search-suggestions' : undefined}
          aria-activedescendant={suggestionsOpen && suggestionIndex >= 0 ? `nav-search-suggestion-${suggestionIndex}` : undefined}
          trailing={!query ? <span className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 md:inline-flex"><Kbd keys={['/']} /></span> : undefined}
        />
        {suggestionsOpen && suggestions.length > 0 && (
          <div id="nav-search-suggestions" role="listbox" className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 shadow-[var(--shadow-pop)]">
            {suggestions.map((suggestion, index) => (
              <Button
                key={suggestion.id}
                id={`nav-search-suggestion-${index}`}
                role="option"
                aria-selected={suggestionIndex === index}
                tabIndex={-1}
                variant="ghost"
                size="sm"
                block
                className={cn('justify-start text-left', suggestionIndex === index && 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]')}
                onMouseEnter={() => setSuggestionIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => applySuggestion(suggestion)}
              >
                {suggestion.kind === 'category' ? <FolderCog size={13} /> : <Search size={13} />}
                <span className="truncate">{suggestion.label}</span>
              </Button>
            ))}
          </div>
        )}
      </div>
    </form>
  )
}