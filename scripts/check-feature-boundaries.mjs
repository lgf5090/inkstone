import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
const features = ['workspace', 'preview', 'notes', 'list', 'tags', 'sidebar']
const core = ['editor', ...features.map((feature) => `features/${feature}`)]
const files = core.flatMap((entry) => walk(path.join(root, entry)))
const violations = []
let checked = 0

for (const file of files) {
  if (/\.test\./.test(file)) continue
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

if (violations.length) {
  console.error(`feature boundary check failed (${violations.length}):`)
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}
console.log(`feature boundary check passed: ${checked} core files import sibling features only through their public entry`)

function checkImport(file, owner, specifier, line) {
  const target = resolveSpecifier(file, specifier)
  if (!target) return
  const targetOwner = ownerOf(target)
  if (!targetOwner || targetOwner === owner) return
  if (isPublicEntry(target, targetOwner)) {
    checked++
    return
  }
  violations.push(
    `${relative(file)}:${line} imports ${relative(target)}; use ${publicAlias(targetOwner)} instead`,
  )
}

function resolveSpecifier(file, specifier) {
  if (specifier.startsWith('@/')) return path.resolve(root, specifier.slice(2))
  if (!specifier.startsWith('.')) return null
  return path.resolve(path.dirname(file), specifier)
}

function ownerOf(file) {
  const rel = relative(file)
  if (rel === 'editor' || rel.startsWith('editor/')) return 'editor'
  const match = /^features\/([^/]+)/.exec(rel)
  return match && features.includes(match[1]) ? `features/${match[1]}` : null
}

function isPublicEntry(target, owner) {
  const normalized = relative(target).replace(/\.(tsx?|jsx?)$/, '').replace(/\/index$/, '')
  return normalized === owner
}

function publicAlias(owner) {
  return owner === 'editor' ? '@/editor' : `@/${owner}`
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