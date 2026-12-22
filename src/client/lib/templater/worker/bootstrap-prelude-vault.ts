/** Template sandbox prelude: vault index, metadata cache, editor, and YAML helpers. */
export const PRELUDE_VAULT = `  // The editor the run began with, as far as a template may see it, in the shape Obsidian gives it:
  // \`activeEditor.file\` and \`activeEditor.editor\`. Reading is real — the selection the page took, and the
  // text of the note when the snapshot carries it. Writing is not this object's job: the run's output and
  // \`tp.file.cursor_append\` are the two ways text reaches a note, and a method that looked like it changed
  // the editor would promise an undo history nobody here can offer. \`view\` stays null for the same reason
  // \`getLeaf\` answers null — the pane is the page's, not something a message can hand over.
  const editorSurface = {
    getSelection: () => run.selection,
    hasSelection: () => run.selection !== '',
    getValue: () => (config.active_file === null ? '' : config.active_file.content),
    replaceSelection: () => {
      throw hostError('not-supported', 'tp.app.workspace.activeEditor.editor.replaceSelection')
    },
    replaceRange: () => {
      throw hostError('not-supported', 'tp.app.workspace.activeEditor.editor.replaceRange')
    },
  }

  const activeEditorSurface = {
    get file() {
      return config.active_file
    },
    editor: editorSurface,
    view: null,
  }

  const workspaceMembers = {
    activeEditor: activeEditorSurface,
    getActiveFile: () => config.active_file,
    // The page owns the panes and cannot hand one to a template, so this answers what Obsidian answers when
    // there is no leaf. \`newLeaf\` has nothing here to ask for.
    getLeaf: () => null,
    openFile: async (file) => {
      await callHost('note.open', [pathArgument('tp.app.workspace.openFile', file)])
    },
    // An event bus a template could not listen to in the first place, so firing an internal event would be
    // a way to ask the app for something no host method allows. The name is said and refused.
    trigger: (name) => {
      throw hostError('not-supported', 'tp.app.workspace.trigger.' + String(name))
    },
  }

  const fileManagerMembers = {
    // Obsidian's one call renames and moves at once, which is why this goes to \`note.move\` with a whole new
    // path: \`tp.file.rename\` and \`tp.file.move\` are the same work split by argument. A destination with no
    // extension gets \`.md\`, because every note in this app's tree has one and a path without it would file
    // the note somewhere its own index cannot find it.
    renameFile: async (file, newPath) => {
      const from = pathArgument('tp.app.fileManager.renameFile', file)
      const wanted = pathArgument('tp.app.fileManager.renameFile', newPath)
      if (wanted === '') throw hostError('path-invalid', 'tp.app.fileManager.renameFile')
      const destination = extensionOf(wanted) === '' ? wanted + '.' + MARKDOWN : wanted
      const answer = await callHost('note.move', [from, destination])
      const entry = recordAnswer('note.move', answer)
      const moved = fileOf(entry)
      forgetNote(from)
      rememberNote(entry)
      // The live file object is what a move changes in Obsidian, so a template that moved its own note reads
      // the new path from \`tp.file.path(true)\` afterwards.
      if (target() !== null && target().path === from) config.target_file = moved
    },
  }

  const vault = new Proxy(vaultMembers, refuseUnknown('tp.app.vault'))
  const metadataCache = new Proxy(metadataMembers, refuseUnknown('tp.app.metadataCache'))
  const workspace = new Proxy(workspaceMembers, refuseUnknown('tp.app.workspace'))
  const fileManager = new Proxy(fileManagerMembers, refuseUnknown('tp.app.fileManager'))

  // A5: the front-matter half of Obsidian's text helpers, read off the text rather than parsed. The offsets
  // are characters and the positions are lines, both counted from the start of what the template passed, and
  // a block that never closes reports \`exists: false\` — the same answer Obsidian gives a note whose \`---\` is
  // still waiting for its partner.
  const getFrontMatterInfo = (text) => {
    const source = typeof text === 'string' ? text : ''
    const lines = source.split('\\n')
    const absent = { exists: false, frontmatter: '', from: 0, to: 0, start: 0, end: 0, lastFrontmatterLine: '' }
    if (lines[0].replace(/\\r$/, '') !== '---') return absent
    let offset = lines[0].length + 1
    let closing = -1
    for (let line = 1; line < lines.length; line += 1) {
      const bare = lines[line].replace(/\\r$/, '')
      if (bare === '---' || bare === '...') {
        closing = line
        break
      }
      offset += lines[line].length + 1
    }
    if (closing < 0) return absent
    const block = lines.slice(1, closing)
    let last = ''
    for (const line of block) {
      if (line.replace(/\\r$/, '').trim() !== '') last = line.replace(/\\r$/, '')
    }
    return {
      exists: true,
      frontmatter: block.join('\\n'),
      from: offset,
      to: Math.min(offset + lines[closing].length + 1, source.length),
      start: 0,
      end: closing,
      lastFrontmatterLine: last,
    }
  }

  // A5: the two YAML helpers. Upstream reaches for Obsidian's \`yaml\` library; this app's page side has that
  // library, but reaching it from a template would be a new host method, and the host method list is frozen.
  // So these two cover the shapes a template can actually produce here — a plain object, and the block this
  // app's own front-matter merge reads back — and refuse by name everything else. An anchor, an alias, a tag,
  // a block scalar, a flow mapping or a multi-document text would come back as a wrong object, and a wrong
  // object written into the reader's note is the failure this layer exists to prevent.
  const YAML_PLAIN_TEXT = /^[A-Za-z][A-Za-z0-9 +_.\\/-]*$/
  const YAML_NUMBER = /^-?\\d+(\\.\\d+)?([eE][-+]?\\d+)?$/
  const YAML_RESERVED_TEXT = ['true', 'false', 'null', '~', 'yes', 'no', 'on', 'off']

  // The whitelist is the reason \`2026-01-01\` and \`Note: today\` come out quoted: quoting something that did
  // not need it is a cosmetic cost, while leaving something unquoted that reads back as another type is a
  // wrong note.
  const yamlPlainText = (text) => {
    if (!YAML_PLAIN_TEXT.test(text)) return false
    if (YAML_RESERVED_TEXT.includes(text.toLowerCase())) return false
    return !text.endsWith(' ')
  }

  const yamlIsScalar = (value) => (typeof value === 'object' ? value === null || value instanceof Date : !Array.isArray(value))

  const yamlScalarText = (value) => {
    if (value === null || value === undefined) return 'null'
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    if (typeof value === 'number') {
      if (!isFinite(value)) throw hostError('not-supported', 'obsidian.stringifyYaml.number')
      return String(value)
    }
    // A Date is written as the text the app's own YAML reader resolves back to a date; read through this
    // build's \`parseYaml\` it is text, which is the one direction the round trip does not close.
    if (value instanceof Date) return value.toISOString()
    if (typeof value === 'string') return yamlPlainText(value) ? value : JSON.stringify(value)
    throw hostError('not-supported', 'obsidian.stringifyYaml.' + typeof value)
  }

  const yamlKeyText = (key) => (yamlPlainText(key) ? key : JSON.stringify(key))

  const yamlMappingLines = (node, indent, seen) => {
    if (seen.has(node)) throw hostError('not-supported', 'obsidian.stringifyYaml.circular')
    seen.add(node)
    const pad = ' '.repeat(indent)
    const lines = []
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (value === null || value === undefined || yamlIsScalar(value)) {
        lines.push(pad + yamlKeyText(key) + ': ' + yamlScalarText(value))
        continue
      }
      const inner = Array.isArray(value)
        ? yamlSequenceLines(value, indent + 2, seen)
        : yamlMappingLines(value, indent + 2, seen)
      if (inner.length === 0) {
        lines.push(pad + yamlKeyText(key) + ': ' + (Array.isArray(value) ? '[]' : '{}'))
        continue
      }
      lines.push(pad + yamlKeyText(key) + ':')
      for (const line of inner) lines.push(line)
    }
    seen.delete(node)
    return lines
  }

  const yamlSequenceLines = (list, indent, seen) => {
    if (seen.has(list)) throw hostError('not-supported', 'obsidian.stringifyYaml.circular')
    seen.add(list)
    const pad = ' '.repeat(indent)
    const lines = []
    for (const item of list) {
      if (item === null || item === undefined || yamlIsScalar(item)) {
        lines.push(pad + '- ' + yamlScalarText(item))
        continue
      }
      if (Array.isArray(item)) throw hostError('not-supported', 'obsidian.stringifyYaml.nested-sequence')
      const inner = yamlMappingLines(item, indent + 2, seen)
      if (inner.length === 0) {
        lines.push(pad + '- {}')
        continue
      }
      // The dash stands where the item's own indent would, so the first line loses two spaces and the rest
      // already carry them.
      lines.push(pad + '- ' + inner[0].slice(indent + 2))
      for (let index = 1; index < inner.length; index += 1) lines.push(inner[index])
    }
    seen.delete(list)
    return lines
  }

  const textOrEmpty = (lines, fallback) => (lines.length === 0 ? fallback : lines.join('\\n'))

  // An empty container is written in flow form because there is nothing to indent, which is what the app's
  // own YAML reader resolves from \`{}\` and \`[]\`.
  const stringifyYaml = (value) => {
    if (Array.isArray(value)) return textOrEmpty(yamlSequenceLines(value, 0, new Set()), '[]')
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      return textOrEmpty(yamlMappingLines(value, 0, new Set()), '{}')
    }
    return yamlScalarText(value)
  }

  // A \`#\` starts a comment only at the beginning of a line or after a space, and never inside a quoted
  // value: the two rules Obsidian's parser applies to the text a template writes back.
  const yamlStripComment = (line) => {
    let quote = ''
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index]
      if (quote !== '') {
        if (char === quote) quote = ''
        continue
      }
      if (char === '"' || char === "'") {
        quote = char
        continue
      }
      if (char === '#' && (index === 0 || line[index - 1] === ' ' || line[index - 1] === '\\t')) return line.slice(0, index)
    }
    return line
  }

  const yamlRows = (source) => {
    const rows = []
    const lines = source.split('\\n')
    for (let number = 0; number < lines.length; number += 1) {
      const line = yamlStripComment(lines[number].replace(/\\r$/, ''))
      const trimmed = line.trim()
      if (trimmed === '') continue
      if (line.startsWith('\\t')) throw hostError('parse-invalid', 'obsidian.parseYaml.tab:' + (number + 1))
      if (trimmed === '---' || trimmed === '...') throw hostError('not-supported', 'obsidian.parseYaml.document')
      rows.push({ indent: line.length - line.replace(/^ +/, '').length, text: trimmed, number: number + 1 })
    }
    return rows
  }

  // \`key: value\` split at the first colon that sits outside a quote and is followed by a space or the end of
  // the line, which is what a plain YAML key has to look like.
  const yamlKeySplit = (text) => {
    let quote = ''
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]
      if (quote !== '') {
        if (char === quote) quote = ''
        continue
      }
      if (char === '"' || char === "'") {
        quote = char
        continue
      }
      if (char === ':' && (index + 1 === text.length || text[index + 1] === ' ')) {
        return { key: text.slice(0, index), value: text.slice(index + 1).trim() }
      }
    }
    return null
  }

  const yamlFlowSplit = (inner) => {
    const parts = []
    let depth = 0
    let quote = ''
    let start = 0
    for (let index = 0; index < inner.length; index += 1) {
      const char = inner[index]
      if (quote !== '') {
        if (char === quote) quote = ''
        continue
      }
      if (char === '"' || char === "'") {
        quote = char
        continue
      }
      if (char === '[') depth += 1
      else if (char === ']') depth -= 1
      else if (char === ',' && depth === 0) {
        parts.push(inner.slice(start, index).trim())
        start = index + 1
      }
    }
    parts.push(inner.slice(start).trim())
    return parts.filter((part) => part !== '')
  }

  const yamlScalar = (text) => {
    if (text === '') return null
    const first = text[0]
    const last = text[text.length - 1]
    if (first === '&' || first === '*' || first === '!' || first === '|' || first === '>') {
      throw hostError('not-supported', 'obsidian.parseYaml.scalar')
    }
    if (first === '{') throw hostError('not-supported', 'obsidian.parseYaml.flow-mapping')
    if (first === '[') {
      if (last !== ']') throw hostError('parse-invalid', 'obsidian.parseYaml.flow-sequence')
      const inner = text.slice(1, -1).trim()
      return inner === '' ? [] : yamlFlowSplit(inner).map((part) => yamlScalar(part))
    }
    if (first === '"') {
      if (last !== '"' || text.length < 2) throw hostError('parse-invalid', 'obsidian.parseYaml.quote')
      try {
        return JSON.parse(text)
      } catch {
        throw hostError('parse-invalid', 'obsidian.parseYaml.quote')
      }
    }
    if (first === "'") {
      if (last !== "'" || text.length < 2) throw hostError('parse-invalid', 'obsidian.parseYaml.quote')
      return text.slice(1, -1).replace(/''/g, "'")
    }
    if (text === 'true') return true
    if (text === 'false') return false
    if (text === 'null' || text === '~') return null
    if (text === '.inf' || text === '-.inf' || text === '+.inf' || text === '.nan') {
      throw hostError('not-supported', 'obsidian.parseYaml.number')
    }
    return YAML_NUMBER.test(text) ? Number(text) : text
  }

  const yamlSequenceRow = (row) => row !== undefined && (row.text === '-' || row.text.startsWith('- '))

  const parseYamlSequence = (rows, cursor) => {
    const built = []
    const indent = rows[cursor.at].indent
    while (cursor.at < rows.length) {
      const row = rows[cursor.at]
      if (row.indent !== indent || !yamlSequenceRow(row)) break
      const rest = row.text === '-' ? '' : row.text.slice(2).trim()
      cursor.at += 1
      // \`- key: value\` is a mapping inside a sequence. Emitting it is easy and reading it back is a second
      // parser, so the shape this build refuses to read is named rather than guessed at.
      if (rest !== '' && yamlKeySplit(rest) !== null) {
        throw hostError('not-supported', 'obsidian.parseYaml.sequence-of-mappings')
      }
      // \`- - a\` is the same argument about a sequence: reading it as the text \`- a\` would be a wrong list.
      if (rest === '-' || rest.startsWith('- ')) {
        throw hostError('not-supported', 'obsidian.parseYaml.nested-sequence')
      }
      built.push(yamlScalar(rest))
    }
    return built
  }

  const parseYamlMapping = (rows, cursor) => {
    const built = {}
    const indent = rows[cursor.at].indent
    while (cursor.at < rows.length) {
      const row = rows[cursor.at]
      if (row.indent < indent) break
      if (row.indent > indent) throw hostError('parse-invalid', 'obsidian.parseYaml.indent:' + row.number)
      const split = yamlKeySplit(row.text)
      if (split === null) throw hostError('parse-invalid', 'obsidian.parseYaml.line:' + row.number)
      cursor.at += 1
      const key = String(yamlScalar(split.key))
      if (split.value !== '') {
        built[key] = yamlScalar(split.value)
        continue
      }
      const next = rows[cursor.at]
      if (next === undefined || next.indent <= indent) {
        built[key] = null
        continue
      }
      built[key] = yamlSequenceRow(next)
        ? parseYamlSequence(rows, cursor)
        : parseYamlMapping(rows, cursor)
    }
    return built
  }

  const parseYaml = (text) => {
    if (typeof text !== 'string') throw hostError('parse-invalid', 'obsidian.parseYaml')
    const rows = yamlRows(text)
    if (rows.length === 0) return null
    // A one-line document that is neither a key nor a list item is a scalar: \`parseYaml('[]')\` answers the
    // empty list and \`parseYaml('text')\` the text, which is what Obsidian's parser hands back for them.
    if (rows.length === 1 && !yamlSequenceRow(rows[0]) && yamlKeySplit(rows[0].text) === null) {
      return yamlScalar(rows[0].text)
    }
    const cursor = { at: 0 }
    const built = yamlSequenceRow(rows[0]) ? parseYamlSequence(rows, cursor) : parseYamlMapping(rows, cursor)
    if (cursor.at !== rows.length) {
      throw hostError('parse-invalid', 'obsidian.parseYaml.indent:' + rows[cursor.at].number)
    }
    return built
  }

`
