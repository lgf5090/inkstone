/** Template sandbox prelude: Templater tp file, date, frontmatter, and command APIs. */
export const PRELUDE_TP = `  const tp = {
    file: fileModule,
    date: dateModule,
    frontmatter,
    system: {
      // \`tp.system.prompt(prompt_text, default_value, throw_on_cancel = false, multi_line = false,
      // select_default_value = false)\`: upstream's own order. Only the last three have defaults, and the
      // dialog itself is the page's — this is the argument list a template is written against.
      prompt: (prompt_text, default_value, throw_on_cancel = false, multi_line = false, select_default_value = false) => settle(callHost('system.prompt', [{
        kind: 'text',
        title: prompt_text === undefined ? '' : String(prompt_text),
        values: [],
        defaultValue: default_value === undefined ? undefined : String(default_value),
        multiLine: multi_line === true,
        selectDefaultValue: select_default_value === true,
        throwOnCancel: throw_on_cancel === true,
      }]), throw_on_cancel === true, null),
      suggester,
      multi_suggester: multiSuggester,
      clipboard: () => callHost('system.clipboard', []),
    },
    web: webModule,
    user: userNamespace,
    hooks: {
      on_all_templates_executed: (callback) => {
        if (typeof callback !== 'function') throw hostError('not-supported', 'hooks.register')
        hooks.push(callback)
        // The callback is kept before the page is told, because it cannot leave the interpreter: the call
        // exists to gate it and to let the page count it. If the page answers with a failure and nobody
        // awaited this, the rejection would have nowhere to go, so it is printed rather than lost.
        const registered = callHost('hooks.register', [hooks.length])
        if (registered && typeof registered.catch === 'function') registered.catch((error) => reportRejected(error))
        return registered
      },
    },
    config,
    obsidian: null,
    app: null,
    moment: null,
    base: { getFileLink: (fileOrLink) => '[[' + String(fileOrLink && fileOrLink.path !== undefined ? fileOrLink.path : fileOrLink ?? '') + ']]' },
  }

  // A rejection nobody awaited is the one failure this layer could lose, so it is not lost: it goes to the
  // console the template author already reads. \`console\` is installed by the host right after this.
  const reportRejected = (error) => {
    const text = error && error.message ? String(error.message) : String(error)
    if (typeof console !== 'undefined' && console && typeof console.error === 'function') {
      console.error('unhandled rejection: ' + text)
    }
  }

  // \`Notice\` draws a toast, and there is no toast in the frozen host method list, so it says so instead of
  // swallowing the message the template wanted shown.
  //
  // A function declaration rather than an arrow: templates write \`new tp.obsidian.Notice("done")\`, and
  // \`new\` on an arrow function throws a \`TypeError\` about constructors — an error with no \`code\`, so the
  // reader would get "is not a constructor" where the honest answer is "this app has no toast surface".
  function noticeUnsupported() {
    throw hostError('not-supported', 'obsidian.Notice')
  }

  // A member this app does not have is answered by something that keeps naming the path it was reached by:
  // templates chain (\`app.vault.adapter.exists(...)\`), and a refusal that stops being a name after one dot
  // turns "this app does not offer that" into "undefined is not a function".
  const refusedMember = (path) => new Proxy(function refused() {
    throw hostError('not-supported', path)
  }, {
    get(_target, key) {
      if (typeof key === 'symbol') return undefined
      if (key === 'then' || key === 'catch' || key === 'finally') return undefined
      return refusedMember(path + '.' + String(key))
    },
  })

  // A7, shared by every facade object: a member this app does not have answers a call that names the whole
  // path, so the template fails at the member it wrote instead of at the next thing that read the
  // \`undefined\`. Symbols and \`then\` keep the exemptions the \`tp.user\` namespace follows — a symbol is the
  // engine probing the object, and a \`then\` that looked like a method would turn \`await tp.app\` into a call
  // that never returns.
  const refuseUnknown = (path) => ({
    get(members, key) {
      if (Object.prototype.hasOwnProperty.call(members, key)) return members[key]
      if (typeof key === 'symbol') return undefined
      if (key === 'then' || key === 'catch' || key === 'finally') return undefined
      return refusedMember(path + '.' + String(key))
    },
  })

  // A note or folder argument is either the object a facade handed out or the path a template typed. The
  // shape is read rather than the class, because a record the page answered with has the same path and the
  // same right to be read as the instance hydrated from it.
  const pathArgument = (member, value) => {
    const text = typeof value === 'string'
      ? value
      : (value !== null && typeof value === 'object' && typeof value.path === 'string' ? value.path : null)
    if (text === null) throw hostError('path-invalid', member)
    return normalizePath(text)
  }

  const textArgument = (member, value) => {
    if (typeof value !== 'string') throw hostError('render-failed', member + '.content')
    return value
  }

  // A write answers the row it touched, and the row is what the index and the file objects are rebuilt from.
  // Anything else is the page failing to say, which is a failure of this run rather than a null to carry on
  // past.
  const recordAnswer = (member, answer) => {
    if (answer === null || typeof answer !== 'object' || typeof answer.path !== 'string') {
      throw hostError('render-failed', member)
    }
    return answer
  }

  const noteEntryOf = (path) => index.notes.find((entry) => entry.path === path) ?? null
  const folderEntryOf = (path) => index.folders.find((entry) => entry.path === path) ?? null

  // The note bodies the run carries with it: the note being written, the one that was open, the template
  // being applied and the library rows it was given. Everything else in the index is a path with no text
  // beside it, which is why \`getFileCache\` answers lightly for those and why reading one is a call.
  const heldNoteOf = (path) => {
    const held = [index.target, index.active, index.template].concat(index.templates)
    for (const ref of held) {
      if (ref && ref.path === path && typeof ref.content === 'string') return ref
    }
    return null
  }

  // What this run has already changed, laid over the snapshot's index for the synchronous lookups. The page
  // keeps its own overlay for the same reason (\`written\` in \`host/page-host.ts\`); a vault object that kept
  // reporting a note it had just created as missing would be the surprise, not this.
  const rememberNote = (entry) => {
    const at = index.notes.findIndex((one) => one.path === entry.path)
    if (at === -1) index.notes.push(entry)
    else index.notes[at] = entry
  }

  const forgetNote = (path) => {
    const at = index.notes.findIndex((one) => one.path === path)
    if (at !== -1) index.notes.splice(at, 1)
  }

  // \`folder.create\` walks a chain one segment at a time and makes every level that was missing, so its
  // answer names one folder while the tree gained several. Recording only the leaf would leave
  // \`getFolderByPath\` answering null about a folder the reader can already see.
  const rememberFolderChain = (created) => {
    let path = ''
    for (const segment of created.path.split('/')) {
      path = path === '' ? segment : path + '/' + segment
      if (folderEntryOf(path) !== null) continue
      index.folders.push(path === created.path ? created : { name: segment, path: path })
    }
  }

  const vaultMembers = {
    read: async (file) => {
      const path = pathArgument('tp.app.vault.read', file)
      const answer = await callHost('note.read', [path])
      const record = answer !== null && typeof answer === 'object' ? answer : null
      if (record === null || typeof record.content !== 'string') throw hostError('render-failed', 'note.read')
      return record.content
    },
    // The cached half means the cache: text the snapshot already holds is the answer, and only a note it does
    // not hold costs a round trip.
    cachedRead: async (file) => {
      const path = pathArgument('tp.app.vault.cachedRead', file)
      const held = heldNoteOf(path)
      if (held !== null) return held.content
      return vaultMembers.read(path)
    },
    // Obsidian's \`create\` asks the vault for an unused name and quietly makes \`Note 2\`. This app refuses a
    // taken path instead (\`note-conflict\` from the page), because two rows reading as one path is a state
    // its index would have to report as ambiguous later — so a template that wants a free name has to ask.
    create: async (path, data) => {
      const wanted = pathArgument('tp.app.vault.create', path)
      const body = textArgument('tp.app.vault.create', data)
      const answer = await callHost('note.create', [wanted, body])
      const entry = recordAnswer('note.create', answer)
      const created = fileOf({ ...entry, content: body })
      rememberNote(entry)
      return created
    },
    modify: async (file, data) => {
      const path = pathArgument('tp.app.vault.modify', file)
      const body = textArgument('tp.app.vault.modify', data)
      await callHost('note.write', [path, body])
      const entry = noteEntryOf(path)
      if (entry !== null) rememberNote({ ...entry, content: body })
    },
    // The app's delete is the recycle bin, and the store owns what happens after that, so Obsidian's
    // \`force\` has nothing here to skip: every delete this facade makes is a soft one.
    delete: async (file) => {
      const path = pathArgument('tp.app.vault.delete', file)
      await callHost('note.delete', [path])
      forgetNote(path)
    },
    exists: (fileOrPath) => {
      const path = pathArgument('tp.app.vault.exists', fileOrPath)
      return path === '' || noteEntryOf(path) !== null || folderEntryOf(path) !== null
    },
    getAbstractFileByPath: (path) => {
      const wanted = pathArgument('tp.app.vault.getAbstractFileByPath', path)
      if (wanted === '') return folderOf({ path: '', name: '' })
      const note = noteEntryOf(wanted)
      if (note !== null) return fileOf(note)
      const folder = folderEntryOf(wanted)
      return folder === null ? null : folderOf(folder)
    },
    getFileByPath: (path) => {
      const note = noteEntryOf(pathArgument('tp.app.vault.getFileByPath', path))
      return note === null ? null : fileOf(note)
    },
    getFolderByPath: (path) => {
      const wanted = pathArgument('tp.app.vault.getFolderByPath', path)
      if (wanted === '') return folderOf({ path: '', name: '' })
      const folder = folderEntryOf(wanted)
      return folder === null ? null : folderOf(folder)
    },
    getFiles: () => index.notes.map((entry) => fileOf(entry)),
    // Every note this app stores is Markdown, so the markdown half of the tree is the whole tree. The filter
    // stays because a template reads the call as "the notes, not the folders", and that is what it gets.
    getMarkdownFiles: () => index.notes
      .filter((entry) => extensionOf(entry.path).toLowerCase() === MARKDOWN)
      .map((entry) => fileOf(entry)),
    getAllLoadedFiles: () => [folderOf({ path: '', name: '' })]
      .concat(index.folders.map((entry) => folderOf(entry)))
      .concat(index.notes.map((entry) => fileOf(entry))),
    getRoot: () => folderOf({ path: '', name: '' }),
    createFolder: async (path) => {
      const wanted = pathArgument('tp.app.vault.createFolder', path)
      if (wanted === '') throw hostError('path-invalid', 'tp.app.vault.createFolder')
      const answer = await callHost('folder.create', [wanted])
      const entry = recordAnswer('folder.create', answer)
      rememberFolderChain(entry)
      return folderOf(entry)
    },
  }

  const HEADING_LINE = /^ {0,3}(#{1,6})[ \\t]+(.*)$/
  // \\x60 is a backtick, written as an escape so this file carries no third kind of quote inside the
  // one template literal that decides which quotes mean what.
  const FENCE_LINE = /^ {0,3}(\\x60{3}|~{3})/

  const headingsOf = (body) => {
    const found = []
    let insideFence = false
    for (const line of body.split('\\n')) {
      if (FENCE_LINE.test(line)) {
        insideFence = !insideFence
        continue
      }
      if (insideFence) continue
      const match = HEADING_LINE.exec(line)
      if (match !== null) found.push({ heading: match[2].trim(), level: match[1].length })
    }
    return found
  }

  // \`[[Target]]\` and \`![[Target]]\`, cut at the alias bar the way Obsidian's own link cache cuts them, and
  // with no positions: the snapshot carries none, so a cache says what the text says and nothing else.
  const linksOf = (body, wantEmbed) => {
    const found = []
    const pattern = /(!?)\\[\\[([^\\]\\n]*)\\]\\]/g
    let match = pattern.exec(body)
    while (match !== null) {
      if ((match[1] === '!') === wantEmbed) found.push({ link: match[2].split('|')[0], original: match[0] })
      match = pattern.exec(body)
    }
    return found
  }

  const cacheOfPath = (path) => {
    const held = heldNoteOf(path)
    if (held === null && noteEntryOf(path) === null) return null
    const body = held === null ? '' : held.content
    const tags = held !== null && Array.isArray(held.tagNames) ? held.tagNames.map(withTagMark) : []
    const matter = held !== null && held.frontmatter !== null && typeof held.frontmatter === 'object'
      ? held.frontmatter
      : null
    return { frontmatter: matter, tags, headings: headingsOf(body), links: linksOf(body, false), embeds: linksOf(body, true) }
  }

  const metadataMembers = {
    // A link is resolved the way \`tp.file.find_tfile\` resolves one: the stored path, the path without
    // \`.md\`, the basename, the title. \`sourcePath\` is Obsidian's parameter and this app has no
    // folder-relative resolution to do with it, so it cannot change which note a link names.
    getFirstLinkpathDest: (linkpath) => {
      const wanted = normalizePath(linkpath)
      const cut = wanted.indexOf('#')
      return cut === -1 ? findByTitle(wanted) : findByTitle(wanted.slice(0, cut))
    },
    getFileCache: (file) => cacheOfPath(pathArgument('tp.app.metadataCache.getFileCache', file)),
    getCache: (path) => cacheOfPath(pathArgument('tp.app.metadataCache.getCache', path)),
  }

`
