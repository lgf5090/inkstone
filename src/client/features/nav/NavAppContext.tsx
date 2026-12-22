import { createContext, useContext, useState, type ReactNode } from 'react'
import type { useNavAppController } from './useNavAppController'

export type NavAppControllerValue = ReturnType<typeof useNavAppController>

const NavAppContext = createContext<NavAppControllerValue | null>(null)
const NavFilterContext = createContext<{ tagFilter: string | null; setTagFilter: (tag: string | null) => void } | null>(null)

export function NavAppProvider({ value, children }: { value: NavAppControllerValue; children: ReactNode }) {
  return <NavAppContext.Provider value={value}>{children}</NavAppContext.Provider>
}

export function NavFilterProvider({ children }: { children: ReactNode }) {
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  return <NavFilterContext.Provider value={{ tagFilter, setTagFilter }}>{children}</NavFilterContext.Provider>
}

export function useNavApp(): NavAppControllerValue {
  const value = useContext(NavAppContext)
  if (!value) throw new Error('NavAppProvider is required')
  return value
}

export function useNavFilter(): { tagFilter: string | null; setTagFilter: (tag: string | null) => void } {
  const value = useContext(NavFilterContext)
  if (!value) throw new Error('NavFilterProvider is required')
  return value
}