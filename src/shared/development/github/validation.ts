/** Shared GitHub identifier and gist filename validation used by client and worker. */

export const GITHUB_USERNAME_PATTERN = /^(?!.*--)[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/

export function isGithubUsername(value: string): boolean {
  return GITHUB_USERNAME_PATTERN.test(value)
}

export function isValidGistFilename(filename: string): boolean {
  return filename !== '.' && filename !== '..' && !/[/\\\u0000-\u001f\u007f]/.test(filename)
}