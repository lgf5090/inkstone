import type { GithubTab } from '../components/ModuleTabs'

export function gotoKeyToTab(key: string): GithubTab | null {
  if (key === 'r') return 'repos'
  if (key === 'g') return 'gists'
  if (key === 's') return 'store'
  return null
}

export function nextRowIndex(focused: number, selected: number, length: number, delta: number): number {
  if (length <= 0) return -1
  const base = focused >= 0 ? focused : selected
  if (base < 0) return delta > 0 ? 0 : length - 1
  return Math.min(length - 1, Math.max(0, base + delta))
}