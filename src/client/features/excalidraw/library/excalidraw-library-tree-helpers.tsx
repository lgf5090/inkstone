import React, { useEffect, useMemo, useState } from 'react'

import { Layers, Loader2 } from 'lucide-react'

import { compileQuery, queryMatches } from '../../../lib/query-match'

import { sanitizeSvg } from '../../../lib/sanitize-svg'

import { extractItemName } from './library-store'

import { restoreSceneElements } from '../../../lib/markdown/excalidraw/loader'
import type { ExcalidrawLibraryFolder, ExcalidrawLibraryItem } from './types'

export interface ExcalidrawLibraryTreeProps {
  api: any
  lib?: any
}

export const PREVIEW_CACHE_LIMIT = 200

/** Bounded: every entry is a full exported SVG string, and this map outlived every surface. */
export const previewCache = new Map<string, string>()

export function readCachedPreview(id: string): string | undefined {
  const hit = previewCache.get(id)
  if (hit !== undefined) {
    previewCache.delete(id)
    previewCache.set(id, hit)
  }
  return hit
}

export function rememberPreview(id: string, svg: string): void {
  previewCache.delete(id)
  previewCache.set(id, svg)
  while (previewCache.size > PREVIEW_CACHE_LIMIT) {
    const oldest = previewCache.keys().next().value
    if (oldest === undefined) break
    previewCache.delete(oldest)
  }
}

export interface StencilItemPreviewProps {
  item: ExcalidrawLibraryItem
  lib?: any
  api?: any
}

export const StencilItemPreview: React.FC<StencilItemPreviewProps> = ({ item, lib, api }) => {
  const [svgHtml, setSvgHtml] = useState<string | null>(() => {
    if (item.svgPreview) return item.svgPreview
    return readCachedPreview(item.id) ?? null
  })
  const [loading, setLoading] = useState(false)
  // The preview markup comes from a library manifest the server stored, not from this app, so it is
  // sanitised on the way to `dangerouslySetInnerHTML`; the memo keeps a parent re-render cheap.
  const safeSvg = useMemo(() => (svgHtml ? sanitizeSvg(svgHtml) : ''), [svgHtml])

  useEffect(() => {
    if (item.svgPreview) {
      setSvgHtml(item.svgPreview)
      rememberPreview(item.id, item.svgPreview)
      return
    }

    const cached = readCachedPreview(item.id)
    if (cached) {
      setSvgHtml(cached)
      return
    }

    let active = true
    const generate = async () => {
      const activeLib = lib || (typeof window !== 'undefined' ? (window as any).ExcalidrawLib : null)
      if (!activeLib || typeof activeLib.exportToSvg !== 'function') return
      if (!item.elements || item.elements.length === 0) return

      setLoading(true)
      try {
        const isDark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
        const restored = activeLib.restoreElements ? activeLib.restoreElements(item.elements, null) : item.elements
        const svg = await activeLib.exportToSvg({
          elements: restored,
          appState: {
            exportBackground: false,
            viewBackgroundColor: 'transparent',
            exportWithDarkMode: isDark,
          },
          files: api?.getFiles ? api.getFiles() : {},
          skipInliningFonts: true,
        })
        if (!active || !svg) return
        svg.style.maxWidth = '100%'
        svg.style.maxHeight = '100%'
        svg.style.width = 'auto'
        svg.style.height = 'auto'
        svg.style.objectFit = 'contain'
        const html = svg.outerHTML
        rememberPreview(item.id, html)
        setSvgHtml(html)
      } catch {
        // A stencil preview is decoration: when the engine refuses to export one (a malformed
        // element, a canvas it cannot paint), the tile falls back to the element count below rather
        // than failing the library that still holds the real shapes.
      } finally {
        if (active) setLoading(false)
      }
    }

    generate()
    return () => {
      active = false
    }
  }, [item.id, item.svgPreview, item.elements, lib, api])

  if (svgHtml) {
    return (
      <div
        className="w-full h-full flex items-center justify-center p-0.5 pointer-events-none select-none [&>svg]:max-w-full [&>svg]:max-h-full [&>svg]:w-auto [&>svg]:h-auto [&>svg]:object-contain"
        dangerouslySetInnerHTML={{ __html: safeSvg }}
      />
    )
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center gap-1 text-[var(--text-tertiary)]">
        <Loader2 size={16} className="animate-spin text-[var(--accent)]" />
      </div>
    )
  }

  return (
    <div className="text-[var(--text-quaternary)] flex flex-col items-center gap-1">
      <Layers size={20} />
      <span className="text-[length:var(--text-10)] tabular-nums">{item.elements?.length || 0}</span>
    </div>
  )
}

export function insertItemToCanvas(item: ExcalidrawLibraryItem, api: any) {
  if (!api || !item.elements || item.elements.length === 0) return
  const appState = api.getAppState ? api.getAppState() : {}
  const zoom = appState?.zoom?.value || 1
  const scrollX = appState?.scrollX || 0
  const scrollY = appState?.scrollY || 0
  const width = appState?.width || window.innerWidth
  const height = appState?.height || window.innerHeight

  const centerX = -scrollX + width / (2 * zoom)
  const centerY = -scrollY + height / (2 * zoom)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const el of item.elements) {
    if (typeof el.x === 'number' && typeof el.y === 'number') {
      minX = Math.min(minX, el.x)
      minY = Math.min(minY, el.y)
      maxX = Math.max(maxX, el.x + (el.width || 0))
      maxY = Math.max(maxY, el.y + (el.height || 0))
    }
  }

  const itemW = Number.isFinite(maxX - minX) ? maxX - minX : 100
  const itemH = Number.isFinite(maxY - minY) ? maxY - minY : 100
  const offsetX = centerX - minX - itemW / 2
  const offsetY = centerY - minY - itemH / 2

  const now = Date.now()
  const idMap = new Map<string, string>()
  for (const el of item.elements) {
    idMap.set(el.id, `el-${now}-${Math.random().toString(36).slice(2, 7)}`)
  }

  const cloned = item.elements.map((el) => {
    const newId = idMap.get(el.id) || `el-${now}-${Math.random().toString(36).slice(2, 7)}`
    const copy = { ...el, id: newId, x: el.x + offsetX, y: el.y + offsetY }
    if (Array.isArray(copy.boundElements)) {
      copy.boundElements = copy.boundElements.map((b: any) => ({
        ...b,
        id: idMap.get(b.id) || b.id,
      }))
    }
    if (copy.containerId) {
      copy.containerId = idMap.get(copy.containerId) || copy.containerId
    }
    return copy
  })

  const existing = api.getSceneElements ? api.getSceneElements() : []
  api.updateScene({
    elements: restoreSceneElements(api, [...existing, ...cloned]),
    appState: {
      selectedElementIds: Object.fromEntries(cloned.map((e) => [e.id, true])),
    },
  })
}

export function itemMatchesQuery(
  item: ExcalidrawLibraryItem,
  compiledQuery: ReturnType<typeof compileQuery>,
  folders: ExcalidrawLibraryFolder[],
): boolean {
  if (!compiledQuery.text) return true
  if (queryMatches(compiledQuery, item.name)) return true
  const extracted = extractItemName(item)
  if (extracted && extracted !== item.name && queryMatches(compiledQuery, extracted)) {
    return true
  }
  if (Array.isArray(item.elements)) {
    for (const el of item.elements) {
      if (el) {
        const text = String(el.text || el.rawText || '').trim()
        if (text && queryMatches(compiledQuery, text)) return true
        if (el?.customData?.name && queryMatches(compiledQuery, String(el.customData.name))) return true
        if (el?.label?.text && queryMatches(compiledQuery, String(el.label.text))) return true
      }
    }
  }
  if (item.folderId) {
    const folder = folders.find((f) => f.id === item.folderId)
    if (folder && queryMatches(compiledQuery, folder.name)) return true
  }
  return false
}
