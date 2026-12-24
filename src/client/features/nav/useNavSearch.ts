import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { compileQuery, type Query } from '../../lib/query-match'
import { usePinyinVersion } from '../../lib/pinyin'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import type { NavLink } from '@shared/nav/model'
import { navApi } from './api'
import { navErrorMessage } from './errors'
import { requestTokens, useNavStore } from './nav-store'
import { createMatcher } from './nav-app-support'
import { useNavApp, useNavFilter } from './NavAppContext'

export function useNavSearch() {
  const app = useNavApp()
  const {
    links, categories, settings, unlocks, counts, selectedCategory, selectedSubcategory,
    rootScope, loadMoreRef, setSortingPinned, setSortingNormal, setSelectedLinks,
  } = app
  const { tagFilter } = useNavFilter()
  const query = useNavStore((state) => state.query)
  const nextOffset = useNavStore((state) => state.nextOffset)
  const loadingMore = useNavStore((state) => state.loadingMore)
  const pinnedTotal = useNavStore((state) => state.pinnedTotal)
  const normalTotal = useNavStore((state) => state.normalTotal)
  const recentLinks = useNavStore((state) => state.recentLinks)
  const frequentLinks = useNavStore((state) => state.frequentLinks)
  const visits = useNavStore((state) => state.visits)
  const loadMore = useNavStore((state) => state.loadMore)
  const pinyinVersion = usePinyinVersion()
  const deferredQuery = useDeferredValue(query)
  const compiledQuery = useMemo(() => compileQuery(deferredQuery), [deferredQuery])
  const [validFilter, setValidFilter] = useState<Query>(() => compiledQuery.error ? compileQuery('') : compiledQuery)
  const matcher = useMemo(() => createMatcher(validFilter), [validFilter, pinyinVersion])
  const effectiveQuery = validFilter.text.trim()
  const paged = nextOffset !== null || pinnedTotal !== null || normalTotal !== null
  const searchFilterActive = Boolean(effectiveQuery || tagFilter)
  const remoteFilter = Boolean(searchFilterActive || (paged && (selectedCategory || selectedSubcategory)))
  const unlockKey = Object.keys(unlocks).sort().join(',')
  const pageKey = `${selectedCategory ?? ''}|${selectedSubcategory ?? ''}|${rootScope}|${validFilter.text}|${tagFilter ?? ''}|${unlockKey}|${paged ? 'paged' : 'local'}|${remoteFilter ? 'remote' : 'local'}`
  useLayoutEffect(() => {
    if (!compiledQuery.error) setValidFilter(compiledQuery)
  }, [compiledQuery])
  useEffect(() => {
    setSortingPinned((current) => (current ? false : current))
    setSortingNormal((current) => (current ? false : current))
    setSelectedLinks((current) => (current.size ? new Set() : current))
  }, [pageKey, setSelectedLinks, setSortingNormal, setSortingPinned])
  const selectedRoot = categories.find((category) => category.id === selectedCategory && !category.parentId) ?? null
  const subcategories = useMemo(() => selectedRoot ? categories.filter((category) => category.parentId === selectedRoot.id).sort((a, b) => a.sortOrder - b.sortOrder) : [], [categories, selectedRoot])
  const [remoteLinks, setRemoteLinks] = useState<NavLink[]>([])
  const [remotePinnedTotal, setRemotePinnedTotal] = useState(0)
  const [remoteNormalTotal, setRemoteNormalTotal] = useState(0)
  const [remoteNextOffset, setRemoteNextOffset] = useState<number | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchAttempt, setSearchAttempt] = useState(0)
  const searchRequestId = useRef(0)
  const searchPagePending = useRef(false)

  useEffect(() => {
    const requestId = ++searchRequestId.current
    searchPagePending.current = false
    if (!paged || !remoteFilter) {
      setRemoteLinks([])
      setRemotePinnedTotal(0)
      setRemoteNormalTotal(0)
      setRemoteNextOffset(null)
      setSearchError(null)
      setSearchLoading(false)
      return
    }
    let active = true
    setSearchLoading(true)
    setSearchError(null)
    void navApi.search(effectiveQuery, selectedSubcategory ?? selectedCategory, Boolean(selectedRoot && !selectedSubcategory && rootScope === 'all'), 0, requestTokens(unlocks), tagFilter)
      .then((result) => {
        if (!active || requestId !== searchRequestId.current) return
        setRemoteLinks(result.links)
        setRemotePinnedTotal(result.pinnedTotal)
        setRemoteNormalTotal(result.normalTotal)
        setRemoteNextOffset(result.nextOffset)
      })
      .catch((error) => {
        if (!active || requestId !== searchRequestId.current) return
        setRemoteLinks([])
        setRemotePinnedTotal(0)
        setRemoteNormalTotal(0)
        setRemoteNextOffset(null)
        setSearchError(navErrorMessage(error))
      })
      .finally(() => { if (active && requestId === searchRequestId.current) setSearchLoading(false) })
    return () => { active = false }
  }, [paged, remoteFilter, effectiveQuery, tagFilter, selectedCategory, selectedSubcategory, selectedRoot, rootScope, unlocks, searchAttempt])

  async function loadMoreSearch(): Promise<void> {
    const offset = remoteNextOffset
    if (!paged || !remoteFilter || offset === null || searchPagePending.current) return
    const requestId = searchRequestId.current
    searchPagePending.current = true
    setSearchLoading(true)
    setSearchError(null)
    try {
      const result = await navApi.search(effectiveQuery, selectedSubcategory ?? selectedCategory, Boolean(selectedRoot && !selectedSubcategory && rootScope === 'all'), offset, requestTokens(unlocks), tagFilter)
      if (requestId !== searchRequestId.current) return
      setRemoteLinks((current) => [...new Map([...current, ...result.links].map((link) => [link.id, link])).values()])
      setRemotePinnedTotal(result.pinnedTotal)
      setRemoteNormalTotal(result.normalTotal)
      setRemoteNextOffset(result.nextOffset)
    } catch (error) {
      if (requestId === searchRequestId.current) setSearchError(navErrorMessage(error))
    } finally {
      searchPagePending.current = false
      if (requestId === searchRequestId.current) setSearchLoading(false)
    }
  }

  const scopedLinks = useMemo(() => {
    if (paged && remoteFilter) return remoteLinks
    let scoped = links
    if (selectedSubcategory) scoped = links.filter((link) => link.categoryId === selectedSubcategory)
    else if (selectedRoot && subcategories.length > 0 && rootScope === 'self') scoped = links.filter((link) => link.categoryId === selectedRoot.id)
    else if (selectedCategory) {
      const scope = new Set([selectedCategory, ...categories.filter((category) => category.parentId === selectedCategory).map((category) => category.id)])
      scoped = links.filter((link) => scope.has(link.categoryId))
    }
    return scoped.filter((link) => (!tagFilter || link.tags.includes(tagFilter)) && matcher(link))
  }, [links, selectedCategory, selectedSubcategory, categories, matcher, selectedRoot, subcategories.length, rootScope, paged, remoteFilter, remoteLinks, tagFilter])

  const showSmart = !selectedCategory && !selectedSubcategory && !remoteFilter
  const recent = useMemo(() => {
    if (!showSmart) return []
    const quota = Math.max(0, settings.display.recentLinksCount)
    if (!quota) return []
    const byId = new Map([...(paged ? recentLinks : []), ...links].map((link) => [link.id, link]))
    return Object.entries(visits)
      .filter(([id, visit]) => visit.lastVisitedAt > 0 && byId.has(id))
      .sort((a, b) => b[1].lastVisitedAt - a[1].lastVisitedAt)
      .slice(0, quota)
      .map(([id]) => byId.get(id)!)
  }, [showSmart, paged, recentLinks, settings.display.recentLinksCount, visits, links])
  const frequent = useMemo(() => {
    if (!showSmart) return []
    const quota = Math.max(0, settings.display.frequentLinksCount)
    if (!quota) return []
    const byId = new Map([...(paged ? frequentLinks.map((item) => item.link) : []), ...links].map((link) => [link.id, link]))
    return Object.entries(visits)
      .filter(([id, visit]) => visit.visitCount > 0 && byId.has(id))
      .sort((a, b) => b[1].visitCount - a[1].visitCount || b[1].lastVisitedAt - a[1].lastVisitedAt)
      .slice(0, quota)
      .map(([id]) => ({ link: byId.get(id)!, count: visits[id]!.visitCount }))
  }, [showSmart, paged, frequentLinks, settings.display.frequentLinksCount, visits, links])
  const pinned = useMemo(() => scopedLinks.filter((link) => link.pinned).sort((a, b) => a.pinnedOrder - b.pinnedOrder), [scopedLinks])
  const normal = useMemo(() => scopedLinks.filter((link) => !link.pinned).sort((a, b) => a.sortOrder - b.sortOrder), [scopedLinks])
  const displayNormalTotal = paged && remoteFilter ? remoteNormalTotal : (selectedCategory || selectedSubcategory ? normal.length : (normalTotal ?? normal.length))
  const hasMoreNormal = paged && (remoteFilter ? remoteNextOffset !== null && normal.length < remoteNormalTotal : nextOffset !== null)
  const displayPinnedTotal = paged && remoteFilter ? remotePinnedTotal : (selectedCategory || selectedSubcategory ? pinned.length : (pinnedTotal ?? pinned.length))
  const hasMorePinned = paged && (remoteFilter ? remoteNextOffset !== null && pinned.length < remotePinnedTotal : nextOffset !== null)

  useEffect(() => {
    const node = loadMoreRef.current
    if (!node || !hasMoreNormal || searchLoading || loadingMore) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        if (remoteFilter) void loadMoreSearch()
        else void loadMore()
      }
    }, { rootMargin: '800px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMoreNormal, remoteFilter, searchLoading, loadingMore, pageKey, loadMore])

  const normalScopeId = selectedSubcategory ?? (selectedRoot && (subcategories.length === 0 || rootScope === 'self') ? selectedRoot.id : null)
  const loadedPinned = links.filter((link) => link.pinned).length
  const pinnedComplete = !paged || (pinnedTotal !== null && loadedPinned >= pinnedTotal)
  const canSortPinned = !selectedCategory && !remoteFilter && pinnedComplete
  const loadedInScope = normalScopeId ? links.filter((link) => link.categoryId === normalScopeId).length : 0
  const totalInScope = normalScopeId ? (counts.byCategory[normalScopeId] ?? 0) : 0
  const normalComplete = !paged || (normalScopeId !== null && loadedInScope >= totalInScope)
  const canSortNormal = !remoteFilter && Boolean(normalScopeId) && normalComplete
  const pageLoading = remoteFilter ? searchLoading : loadingMore

  function advancePinned(): void {
    if (remoteFilter) void loadMoreSearch()
    else void loadMore()
  }

  function advanceNormal(): void {
    if (remoteFilter) void loadMoreSearch()
    else void loadMore()
  }

  const selectedSubcategoryName = categories.find((category) => category.id === selectedSubcategory)?.name ?? null
  const navContext = useMemo<NavAssistantContext>(() => ({
    categoryId: selectedCategory,
    categoryName: selectedRoot?.name ?? null,
    subcategoryId: selectedSubcategory,
    subcategoryName: selectedSubcategoryName,
    query: query.trim() || null,
    totalLinks: counts.total,
    visibleLinks: scopedLinks.length,
    pinnedCount: pinned.length,
    lockedCategories: categories.filter((category) => category.hasPassword && !unlocks[category.id]).length,
    unlockTokens: requestTokens(unlocks),
  }), [selectedCategory, selectedRoot?.name, selectedSubcategory, selectedSubcategoryName, query, counts.total, scopedLinks.length, pinned.length, categories, unlocks])

  return {
    paged, remoteFilter, searchFilterActive, searchError, remoteNextOffset, loadMoreSearch, setSearchAttempt,
    searchLoading, remoteLinks, pinned, displayPinnedTotal, canSortPinned, hasMorePinned,
    pageKey, displayNormalTotal, canSortNormal, normal, hasMoreNormal, normalScopeId,
    advancePinned, advanceNormal, pageLoading, subcategories, selectedRoot, showSmart,
    recent, frequent, navContext,
  }
}