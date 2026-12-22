export function defaultProjectViewTitle(locale?: string): string {
  return locale?.toLowerCase().startsWith('zh') ? '\u770b\u677f' : 'Board'
}