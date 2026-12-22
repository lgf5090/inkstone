

import { scriptInstallCommand } from '@shared/scriptshub/command'

export type Density = 'comfortable' | 'compact'
export type Layout = 'list' | 'grid'
export type PanelKind = 'history' | 'publish'
export function downloadJson(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function commandFor(path: string, fileName: string, language: string): string {
  return scriptInstallCommand({ origin: window.location.origin, path, fileName, language })
}
