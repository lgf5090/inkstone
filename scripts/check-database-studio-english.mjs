import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const files = [
  'src/client/features/development/database/drivers.ts',
  'src/client/features/development/database/sqlite-memory.ts',
  'src/client/features/development/database/useStudioLocalFiles.ts',
  'src/client/features/development/database/query-tab-support.ts',
  'src/client/features/development/database/DataTransferDialog.tsx',
  'src/client/features/development/database/api.ts',
  'src/client/features/development/database/row-ops.ts',
  'src/client/features/development/database/RowDetailPanel.tsx',
  'src/client/features/development/database/transfer-insert.ts',
  'src/client/features/development/database/capability-text.ts',
]

const sentence = /(['"`])(?:(?!\1)[^\\])*?[A-Z][A-Za-z0-9'-]*(?: [A-Za-z0-9'{}().,:-]+){2,}[.!?](?:(?!\1)[^\\])*\1/g
const ignored = /\bconsole\.|\/\/|\/\*|\bt\('development\./

let failed = false
for (const relative of files) {
  const content = readFileSync(join(process.cwd(), relative), 'utf8')
  const lines = content.split('\n')
  lines.forEach((line, index) => {
    if (ignored.test(line)) return
    for (const match of line.matchAll(sentence)) {
      console.error(`${relative}:${index + 1}: hard-coded English sentence ${match[0]}`)
      failed = true
    }
  })
}

if (failed) process.exit(1)
console.log('database Studio English sentence check passed')