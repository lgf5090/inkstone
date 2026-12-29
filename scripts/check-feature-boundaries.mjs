import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
const features = fs.readdirSync(path.join(root, 'features'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
const core = ['editor', ...features.map((feature) => `features/${feature}`)]
const violations = []
let checked = 0
let publicImports = 0

for (const entry of core) {
  for (const file of walk(path.join(root, entry))) {
    if (/\.(test|spec)\./.test(file)) continue
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const owner = ownerOf(file)
    const visit = (node) => {
      let specifier = ''
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) specifier = node.moduleSpecifier.text
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const first = node.arguments[0]
        if (first && ts.isStringLiteral(first)) specifier = first.text
      }
      if (specifier) checkImport(file, owner, specifier, source.getLineAndCharacterOfPosition(node.getStart()).line + 1)
      ts.forEachChild(node, visit)
    }
    visit(source)
    checked++
  }
}

if (violations.length) {
  console.error(`feature boundary check failed (${violations.length}):`)
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}
console.log(`feature boundary check passed: ${checked} core files, ${publicImports} cross-feature imports use explicit public module paths`)

function checkImport(file, owner, specifier, line) {
  const isAlias = specifier.startsWith('@/')
  const target = resolveSpecifier(file, specifier)
  if (!target) {
    if (isAlias) violations.push(`${relative(file)}:${line} imports ${specifier}, which does not resolve to a source file`)
    return
  }
  const targetOwner = ownerOf(target)
  if (!targetOwner || targetOwner === owner) return
  if (!isAlias) {
    violations.push(`${relative(file)}:${line} imports ${relative(target)} through a relative path; use @/${targetOwner}/${modulePath(target, targetOwner)} instead`)
    return
  }
  if (!aliasMatchesOwner(specifier, targetOwner)) {
    violations.push(`${relative(file)}:${line} imports ${specifier}; use an explicit @/${targetOwner}/<module> public path`)
    return
  }
  publicImports++
}

function resolveSpecifier(file, specifier) {
  if (specifier.startsWith('@/')) return resolveFile(path.join(root, specifier.slice(2)))
  if (!specifier.startsWith('.')) return null
  return resolveFile(path.resolve(path.dirname(file), specifier))
}

function resolveFile(base) {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

function ownerOf(file) {
  const rel = relative(file)
  if (rel === 'editor' || rel.startsWith('editor/')) return 'editor'
  const match = /^features\/([^/]+)/.exec(rel)
  return match && features.includes(match[1]) ? `features/${match[1]}` : null
}

function aliasMatchesOwner(specifier, owner) {
  const prefix = `@/${owner}/`
  return specifier.startsWith(prefix) && specifier.length > prefix.length
}

function modulePath(target, owner) {
  return relative(target)
    .replace(/\.(tsx?|jsx?)$/, '')
    .replace(/^editor\//, '')
    .replace(new RegExp(`^${owner}/`), '')
    .replace(/\/index$/, '')
}

function relative(file) {
  return path.relative(root, file).replaceAll('\\', '/')
}

function walk(dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}