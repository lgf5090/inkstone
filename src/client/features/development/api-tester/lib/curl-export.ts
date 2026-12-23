import type { CollectionNode } from '@shared/development/api-tester/types'
import { defaultRequest } from '@shared/development/api-tester/state'
import { t } from '../../../../lib/i18n'
import { generateCode } from './codegen'
import { prepareCodegenRequest } from './codegen-request'
import { childrenOf, subtreeIds } from './tree'
import type { Variable } from './variables'

/** A file name a shell script can be saved under without surprising the reader. */
export function curlExportFileName(name: string): string {
  const base = name.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '')
  return `${base || 'collection'}-curl-${new Date().toISOString().slice(0, 10)}.sh`
}

/**
 * Every request under a folder as one pasteable shell script.
 *
 * The output is meant to be run, not read, so each request is preceded by the name it has in the
 * tree and the variables are resolved the same way the composer resolves them. A WebSocket node has
 * no cURL equivalent; it is named in a comment rather than silently left out.
 */
export async function collectionCurlScript(
  nodes: readonly CollectionNode[],
  folder: CollectionNode,
  variables: readonly Variable[],
): Promise<string> {
  const scope = subtreeIds(nodes, folder.id)
  const lines: string[] = ['#!/usr/bin/env bash', `# ${folder.name}`]
  let count = 0

  const walk = async (parentId: string) => {
    for (const node of childrenOf(nodes, parentId)) {
      if (!scope.has(node.id)) continue
      if (node.type === 'folder') {
        await walk(node.id)
        continue
      }
      if ((node.kind ?? 'rest') === 'websocket') {
        lines.push('', `# ${node.name}: ${t('development.apitester.curl_export_skipped')}`)
        continue
      }
      const request = node.request ?? defaultRequest()
      const prepared = await prepareCodegenRequest(request, node.kind ?? 'rest', variables)
      const snippet = generateCode('curl', prepared.request)
      if (!snippet) continue
      lines.push('', `# ${node.name}`, snippet)
      count += 1
    }
  }

  await walk(folder.id)
  if (count === 0) lines.push('', `# ${t('development.apitester.curl_export_empty')}`)
  return `${lines.join('\n')}\n`
}
