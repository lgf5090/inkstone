import { publicationUrlPath } from './path'

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function scriptInstallCommand(input: {
  origin: string
  path: string
  fileName: string
  language: string
  token?: string
}): string {
  const url = new URL(publicationUrlPath(input.path), input.origin).toString()
  const header = input.token ? ` -H ${shellQuote(`X-Scriptshub-Token: ${input.token}`)}` : ''
  if (input.language === 'shell') return `curl -fsSL${header} ${shellQuote(url)} | bash`
  return `curl -fsSL${header} ${shellQuote(url)} -o ${shellQuote(input.fileName)}`
}
