export const HELP_ROOT = '/imgbed/help'

export function isImgbedPublicPath(pathname: string): boolean {
  return /^\/imgbed\/(?:browse|share|album|guest|help)(\/|$)/.test(pathname)
}

export function isImgbedHelpPath(pathname: string): boolean {
  return /^\/imgbed\/help(?:\/[A-Za-z0-9_-]+)?\/?$/.test(pathname)
}

export function helpSlugFromPath(pathname: string): string | null | undefined {
  if (!isImgbedHelpPath(pathname)) return undefined
  const slug = pathname.slice(HELP_ROOT.length).replace(/^\/+|\/+$/g, '')
  return slug || null
}
