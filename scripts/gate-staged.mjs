import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const lintExtensions = /\.(?:[cm]?[jt]sx?)$/
const staged = execFileSync('git', ['-C', root, 'diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
  encoding: 'utf8',
})
  .split('\0')
  .map((file) => file.trim())
  .filter((file) => file && lintExtensions.test(file))
if (staged.length === 0) process.exit(0)
const eslint = resolve(root, 'node_modules/eslint/bin/eslint.js')
if (!existsSync(eslint)) {
  console.error('ESLint is not installed. Run npm ci before committing.')
  process.exit(1)
}
const result = spawnSync(process.execPath, [eslint, ...staged], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)