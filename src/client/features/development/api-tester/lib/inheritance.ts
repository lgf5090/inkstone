import type { ApiTesterState, AuthConfig, CollectionNode } from '@shared/development/api-tester/types'
import { defaultRequest } from '@shared/development/api-tester/state'
import { ancestorIds } from './tree'
import { activeVariables, type Variable } from './variables'

/**
 * Folder settings a request inherits.
 *
 * The nearest folder wins for auth and variables, while scripts run outermost first so a suite can
 * prepare a token in a parent folder and let each request add to it. A request that sets any of these
 * itself keeps it: inheritance only fills what the request left empty.
 */
export function folderChain(nodes: readonly CollectionNode[], id: string): CollectionNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const chain: CollectionNode[] = []
  // `ancestorIds` answers nearest first; reversing gives the order scripts run in.
  for (const ancestorId of ancestorIds(nodes, id).reverse()) {
    const node = byId.get(ancestorId)
    if (node?.type === 'folder') chain.push(node)
  }
  return chain
}

function joinedScript(
  chain: readonly CollectionNode[],
  node: CollectionNode,
  key: 'preScript' | 'tests',
): string {
  return [...chain.map((folder) => folder[key] ?? ''), node[key] ?? '']
    .filter((part) => part.trim())
    .join('\n\n')
}

/** The pre-request and test scripts a request actually runs, parent folders included. */
export function effectiveScripts(
  nodes: readonly CollectionNode[],
  node: CollectionNode,
): { preScript: string; tests: string } {
  const chain = folderChain(nodes, node.id)
  return {
    preScript: joinedScript(chain, node, 'preScript'),
    tests: joinedScript(chain, node, 'tests'),
  }
}

/** The folder whose auth a request without its own uses, if any. */
export function inheritedAuthFolder(
  nodes: readonly CollectionNode[],
  node: CollectionNode,
): CollectionNode | null {
  if (node.request && node.request.auth.type !== 'inherit') return null
  const chain = folderChain(nodes, node.id)
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const auth = chain[index]?.auth
    if (auth && auth.type !== 'none' && auth.type !== 'inherit') return chain[index]!
  }
  return null
}

/** The auth a request is sent with: its own when set, otherwise the nearest parent folder's. */
export function effectiveAuth(nodes: readonly CollectionNode[], node: CollectionNode): AuthConfig {
  if (node.request && node.request.auth.type !== 'inherit') return node.request.auth
  return inheritedAuthFolder(nodes, node)?.auth ?? node.request?.auth ?? defaultRequest().auth
}

/**
 * Variables as this request sees them: folder variables closest-first, then the environment ones
 * that are not shadowed. Resolution takes the first match, so the order is the precedence.
 */
export function variablesForNode(state: ApiTesterState, node: CollectionNode): Variable[] {
  const chain = folderChain(state.nodes, node.id)
  const seen = new Set<string>()
  const folderVariables: Variable[] = []
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    for (const entry of chain[index]?.variables ?? []) {
      if (!entry.enabled || !entry.key || seen.has(entry.key)) continue
      seen.add(entry.key)
      folderVariables.push({ key: entry.key, value: entry.value })
    }
  }
  return [...folderVariables, ...activeVariables(state).filter((variable) => !seen.has(variable.key))]
}
