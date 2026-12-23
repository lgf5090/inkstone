import type { GithubTreeEntry } from '@shared/development/github/types'

export interface GithubFileTreeNode {
  name: string
  path: string
  type: 'dir' | 'file'
  size: number | null
  children: GithubFileTreeNode[]
}

function createDir(name: string, path: string): GithubFileTreeNode {
  return { name, path, type: 'dir', size: null, children: [] }
}

export function buildGithubFileTree(entries: readonly GithubTreeEntry[]): GithubFileTreeNode[] {
  const root: GithubFileTreeNode[] = []
  for (const entry of entries) {
    if (entry.type !== 'blob') continue
    const segments = entry.path.split('/').filter(Boolean)
    if (segments.length === 0) continue
    let level = root
    let prefix = ''
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!
      prefix = prefix ? `${prefix}/${segment}` : segment
      const isFile = index === segments.length - 1
      if (isFile) {
        if (level.some((node) => node.type === 'file' && node.path === prefix)) continue
        level.push({ name: segment, path: prefix, type: 'file', size: entry.size, children: [] })
        continue
      }
      let dir = level.find((node) => node.type === 'dir' && node.path === prefix)
      if (!dir) {
        dir = createDir(segment, prefix)
        level.push(dir)
      }
      level = dir.children
    }
  }
  const sortLevel = (nodes: GithubFileTreeNode[]): GithubFileTreeNode[] => {
    nodes.sort((left, right) => {
      if (left.type !== right.type) return left.type === 'dir' ? -1 : 1
      return left.name.localeCompare(right.name)
    })
    for (const node of nodes) {
      if (node.children.length > 0) sortLevel(node.children)
    }
    return nodes
  }
  return sortLevel(root)
}

function languageFromFilename(name: string): string | null {
  const lower = name.toLowerCase()
  if (lower === 'dockerfile') return 'dockerfile'
  if (lower === 'makefile') return 'bash'
  const dot = lower.lastIndexOf('.')
  if (dot <= 0 || dot === lower.length - 1) return null
  return lower.slice(dot + 1)
}

export { languageFromFilename }

export const IMAGE_FILE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'])

export function isImageFilename(name: string): boolean {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  return dot > 0 && IMAGE_FILE_EXTENSIONS.has(lower.slice(dot + 1))
}