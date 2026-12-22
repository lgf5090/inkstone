export function defaultProjectViewTitle(locale?: string): string {
  return locale?.toLowerCase().startsWith('zh') ? '看板' : 'Board'
}