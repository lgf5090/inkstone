/** Shared GitHub identifier and gist filename validation used by client and worker. */

export const GITHUB_USERNAME_PATTERN = /^(?!.*--)[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/

export function isGithubUsername(value: string): boolean {
  return GITHUB_USERNAME_PATTERN.test(value)
}

export function isValidGistFilename(filename: string): boolean {
  return filename !== '.' && filename !== '..' && !/[/\\\u0000-\u001f\u007f]/.test(filename)
}

const REPO_PATH_SEGMENT = /^[^/\\\u0000-\u001f\u007f]{1,255}$/

export function normalizeGithubRepoPath(value: string, maxLength = 512): string | null {
  if (!value || value.length > maxLength || value.startsWith('/') || value.endsWith('/')) return null
  const segments = value.split('/')
  if (segments.some((segment) => !REPO_PATH_SEGMENT.test(segment) || segment === '.' || segment === '..' || segment.trim() !== segment)) return null
  return value
}