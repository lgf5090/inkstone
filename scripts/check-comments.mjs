import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { walkSource } from './lib/scratch-files.mjs'

const RUNNER_DIRECTIVE = /^\/\/ @vitest-environment [\w-]+$/
const HAN = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u
const failures = []
let commentCount = 0

const roots = ['src', 'scripts', 'tests']
const files = [
  ...roots.filter((root) => fs.existsSync(root)).flatMap((root) => [...walkSource(path.resolve(root))]),
  ...['vite.config.ts', 'vitest.config.ts', 'index.html', 'wrangler.toml', 'wrangler.kv.toml', 'wrangler.demo.toml']
    .map((file) => path.resolve(file))
    .filter((file) => fs.existsSync(file)),
]

for (const file of files) {
  const extension = path.extname(file).toLowerCase()
  const text = fs.readFileSync(file, 'utf8')
  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(extension)) {
    scanScript(file, text)
  } else if (extension === '.css') {
    scanCss(file, text)
  } else if (extension === '.html') {
    for (const match of text.matchAll(/<!--[\s\S]*?-->/g)) check(file, match[0])
  } else if (extension === '.toml') {
    for (const line of text.split(/\r?\n/)) {
      const index = line.indexOf('#')
      if (index >= 0) check(file, line.slice(index))
    }
  }
}

if (failures.length) {
  console.error(`comment policy check failed (${failures.length}):`)
  failures.forEach((failure) => console.error(`  ${failure}`))
  process.exit(1)
}

console.log(`comment policy check passed: ${commentCount} comments across ${files.length} files follow the English-comment rule`)

function scanScript(file, text) {
  const scriptKind = file.endsWith('.tsx') || file.endsWith('.jsx')
    ? ts.ScriptKind.TSX
    : file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs')
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind)
  const literalRanges = []
  collectLiterals(source)
  literalRanges.sort((left, right) => left.start - right.start)

  for (const match of text.matchAll(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g)) {
    if (!insideLiteral(match.index) && !RUNNER_DIRECTIVE.test(match[0])) check(file, match[0])
  }

  function collectLiterals(node) {
    if (
      ts.isRegularExpressionLiteral(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) literalRanges.push({ start: node.getStart(source), end: node.getEnd() })
    ts.forEachChild(node, collectLiterals)
  }

  function insideLiteral(index) {
    return literalRanges.some((range) => index >= range.start && index < range.end)
  }
}

function scanCss(file, text) {
  let quote = null
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (char === '\\') index++
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      if (end < 0) {
        failures.push(`${relative(file)} contains an unterminated CSS comment`)
        return
      }
      check(file, text.slice(index, end + 2))
      index = end + 1
    }
  }
}

function check(file, comment) {
  commentCount++
  const match = HAN.exec(comment)
  if (!match) return
  const codePoint = `U+${match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`
  failures.push(
    `${relative(file)} holds a Chinese character (${codePoint}) in a comment: ${preview(comment)} — ` +
      `write comments in English, and cite the code point (${codePoint}) or use a \\uXXXX escape when naming Chinese text.`,
  )
}

function preview(comment) {
  const flat = comment.replace(/\s+/g, ' ').trim()
  return flat.length > 96 ? `${flat.slice(0, 96)}...` : flat
}

function relative(file) {
  return path.relative(process.cwd(), file).replaceAll('\\', '/')
}