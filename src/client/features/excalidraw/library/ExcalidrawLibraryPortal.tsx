import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { ExcalidrawLibraryTree } from './ExcalidrawLibraryTree'
export const ExcalidrawLibraryPortal: React.FC<{
  api: any
  lib?: any
  hostRef?: React.RefObject<HTMLDivElement | null>
  /**
   * Whether the engine's library sidebar is open, which the surface already learns from the engine's
   * own onChange. Watching the canvas subtree for the slot instead meant a querySelector on every DOM
   * change the engine makes mid-drag, and the observer never disconnected while the sidebar was closed
   * because the slot it was looking for never existed.
   */
  open: boolean
}> = ({ api, lib, hostRef, open }) => {
  const [container, setContainer] = useState<Element | null>(null)

  useEffect(() => {
    if (!open) {
      setContainer(null)
      return
    }
    let cancelled = false
    let left = 40
    const locate = () => {
      if (cancelled) return
      const root = hostRef?.current ?? document
      const target = root.querySelector('.layer-ui__library')
      if (target) {
        setContainer(target)
        return
      }
      if (--left <= 0) return
      window.setTimeout(locate, 50)
    }
    locate()
    return () => {
      cancelled = true
    }
  }, [open, hostRef])

  if (!open || !container || !container.isConnected) return null

  return createPortal(
    <div data-ink-library-tree="true" className="h-full w-full flex flex-col overflow-hidden">
      <ExcalidrawLibraryTree api={api} lib={lib} />
    </div>,
    container,
  )
}
