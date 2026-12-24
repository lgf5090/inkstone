import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const hooksDir = resolve(root, '.githooks')
if (!existsSync(hooksDir)) {
  throw new Error('The .githooks directory is missing')
}
execFileSync('git', ['-C', root, 'config', 'core.hooksPath', '.githooks'], { stdio: 'inherit' })
console.log('Git hooks enabled: .githooks (pre-commit staged lint, pre-push typecheck)')