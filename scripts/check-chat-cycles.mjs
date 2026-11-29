import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const configPath = path.join(root, 'tsconfig.json')
const configFile = ts.readConfigFile(configPath, ts.sys.readFile)
if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'))
const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root)
const roots = []
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (/\.tsx?$/.test(entry.name)) roots.push(full)
  }
}
walk(path.join(root, 'src/client/features/chat'))
walk(path.join(root, 'src/worker/assistant'))
roots.push(path.join(root, 'src/worker/routes/assistant.ts'))
roots.push(path.join(root, 'src/worker/nav/tools.ts'))
roots.push(path.join(root, 'src/shared/assistant.ts'))
for (const entry of fs.readdirSync(path.join(root, 'src/shared'))) {
  if (/^assistant-.*\.ts$/.test(entry)) roots.push(path.join(root, 'src/shared', entry))
}
const program = ts.createProgram([...new Set(roots)], config.options)
const graph = new Map()
for (const source of program.getSourceFiles()) {
  const file = path.resolve(source.fileName)
  if (!file.startsWith(path.join(root, 'src')) || source.isDeclarationFile) continue
  const deps = []
  for (const statement of source.statements) {
    const specifier = ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
      ? statement.moduleSpecifier
      : undefined
    if (!specifier || !ts.isStringLiteral(specifier)) continue
    const resolved = ts.resolveModuleName(specifier.text, source.fileName, config.options, ts.sys).resolvedModule
    if (resolved) deps.push(path.resolve(resolved.resolvedFileName))
  }
  graph.set(file, deps)
}
let index = 0
const stack = []
const onStack = new Set()
const indices = new Map()
const low = new Map()
const cycles = []
function visit(node) {
  indices.set(node, index)
  low.set(node, index++)
  stack.push(node)
  onStack.add(node)
  for (const dep of graph.get(node) ?? []) {
    if (!graph.has(dep)) continue
    if (!indices.has(dep)) {
      visit(dep)
      low.set(node, Math.min(low.get(node), low.get(dep)))
    } else if (onStack.has(dep)) {
      low.set(node, Math.min(low.get(node), indices.get(dep)))
    }
  }
  if (low.get(node) !== indices.get(node)) return
  const component = []
  let member
  do {
    member = stack.pop()
    onStack.delete(member)
    component.push(member)
  } while (member !== node)
  if (component.length > 1 || (graph.get(node) ?? []).includes(node)) cycles.push(component)
}
for (const node of graph.keys()) if (!indices.has(node)) visit(node)
if (cycles.length) {
  for (const cycle of cycles) {
    console.error(`dependency cycle: ${cycle.map((file) => path.relative(root, file)).join(' -> ')}`)
  }
  process.exitCode = 1
} else {
  console.log(`chat dependency check passed: ${graph.size} files, no cycles`)
}
