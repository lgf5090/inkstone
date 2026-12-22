export const PRELUDE_CORE_HEAD = `(() => {
  const jsonToValue = (text) => text === null ? null : JSON.parse(text)

  // An error the template can name: \`code\` is the token the interface translates, and the message keeps
  // the same "code: detail" shape the worker uses, so one reading works on both sides of the boundary.
  const hostError = (code, detail) => {
    const error = new Error(detail === undefined || detail === null ? code : code + ':' + detail)
    error.name = 'TemplaterError'
    error.code = code
    if (detail !== undefined && detail !== null) error.detail = detail
    return error
  }

  const callHost = (method, args) => {
    if (typeof __host !== 'object' || __host === null) throw hostError('sandbox-unavailable', method)
    return __host.call(method, args)
  }

  // Obsidian keeps file times as a 'YYYYMMDDHHMMSS' string and Templater feeds that string straight to
  // moment(), which reads it as ISO 8601 basic. Producing the same shape here is what makes
  // tp.file.creation_date() behave like the reference panel says, instead of merely looking right.
  const stamp = (epoch) => (typeof epoch === 'number' && isFinite(epoch)
    ? moment(epoch).format('YYYYMMDDHHMMSS') : '')

  // What the run was told about itself before any template text ran: the instant the page took, the
  // reader's language, and the selection the reader had made. Installed with the snapshot, because a
  // template must not be able to move any of the three, and \`tp.file.selection()\` has to answer the
  // selection the run *began* with rather than whatever the reader dragged over while it was running.
  const run = { startedAt: 0, locale: '', selection: '' }

  // Upstream reads a live clock; this port reads the one instant the page took, which is what
  // \`TemplateRunContext.startedAt\` exists for — without it two commands in one template can straddle
  // midnight and disagree about today.
  const nowMoment = () => (run.startedAt ? moment(run.startedAt) : moment())

  const basenameOf = (path) => {
    const text = String(path ?? '')
    return text.slice(text.lastIndexOf('/') + 1)
  }

  const extensionOf = (path) => {
    const name = basenameOf(path)
    const dot = name.lastIndexOf('.')
    return dot <= 0 ? '' : name.slice(dot + 1)
  }

  const withoutExtension = (path) => {
    const name = basenameOf(path)
    const dot = name.lastIndexOf('.')
    return dot <= 0 ? name : name.slice(0, dot)
  }

  const normalizePath = (path) => {
    if (typeof path !== 'string') return ''
    return path.replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '').replace(/\\/+/g, '/')
  }

  const parseLinktext = (linktext) => {
    const parts = String(linktext ?? '').split('#')
    const path = parts.shift() ?? ''
    if (parts.length === 0) return { path, subpath: null }
    const target = parts.join('#')
    const type = target[0] === '^' ? 'block-id' : 'heading'
    return { path, subpath: { type, target: type === 'block-id' ? target.slice(1) : target } }
  }

  // Obsidian's \`getAllTags\` answers a note's tags with their \`#\` still on them, and null when it has
  // none. The snapshot carries the names bare — computed host-side off the body and the frontmatter the
  // same way Obsidian does — so this only puts the mark back and keeps upstream's null.
  const withTagMark = (name) => {
    const text = String(name)
    return text[0] === '#' ? text : '#' + text
  }

  const getAllTags = (cache) => {
    const names = cache && Array.isArray(cache.tags) ? cache.tags : null
    if (!names || names.length === 0) return null
    return names.map(withTagMark)
  }

  // Upstream's inclusion guard, at the same number: \`InternalModuleFile.ts\` counts depth per run and
  // throws past ten, and its spec pins both the tenth level and the eleventh.
  const DEPTH_LIMIT = 10

  // Every note this app stores is Markdown, which is what \`context/file-wrapper.ts\` calls
  // MARKDOWN_EXTENSION. It is spelled again here rather than imported because the worker half may not
  // reach into a page module at all — the rule \`tests/templater-protocol-purity.test.ts\` reads off the graph.
  const MARKDOWN = 'md'

  // The three characters a note name cannot hold. Upstream's \`tp.file.rename\` refuses them before it moves
  // anything (\`InternalModuleFile.ts:281\`), and this app's tree reads a \`/\` as a folder and a \`:\` as a
  // drive, so the refusal is the same one for the same reason. Kept apart from \`normalizePath\` because a
  // name is not a path: folding the separators away would silently turn one refused name into another.
  const FORBIDDEN_IN_NAME = /[\\\\/:]+/

  const LINK_PATTERN = /^\\[\\[(.*)\\]\\]$/

  // The run's own note table, filled by TypeScript from the snapshot. It is data, not objects: entries are
  // looked up by path and hydrated on demand, so asking for one folder does not build twenty thousand files.
  const index = { notes: [], folders: [], templates: [], target: null, active: null, template: null }

  // One instance per path, so \`a === b\` and \`instanceof\` both hold for the same note asked for twice.
  const instances = new Map()

  class TAbstractFile {
    constructor(path, name) {
      this.path = path
      this.name = name
    }
    get parent() {
      const cut = this.path.lastIndexOf('/')
      if (cut === -1) return folderOf({ path: '', name: '' })
      const parentPath = this.path.slice(0, cut)
      const entry = index.folders.find((folder) => folder.path === parentPath)
      return folderOf(entry ?? { path: parentPath, name: basenameOf(parentPath) })
    }
  }

  class TFile extends TAbstractFile {
    constructor(data) {
      super(data.path, data.name ?? basenameOf(data.path))
      this.basename = data.basename ?? withoutExtension(data.path)
      this.extension = data.extension ?? extensionOf(data.path)
      this.stat = {
        ctime: stamp(data.createdAt),
        mtime: stamp(data.updatedAt),
        ctimeMs: typeof data.createdAt === 'number' ? data.createdAt : 0,
        mtimeMs: typeof data.updatedAt === 'number' ? data.updatedAt : 0,
        size: typeof data.size === 'number' ? data.size : (typeof data.content === 'string' ? data.content.length : 0),
        type: 'file',
      }
      this.content = typeof data.content === 'string' ? data.content : ''
      this.frontmatter = data.frontmatter ?? null
      this.tags = Array.isArray(data.tagNames) ? data.tagNames.slice() : []
      this.empty = data.isEmpty === true
    }
    get folder() {
      return this.parent
    }
    isFolder() {
      return false
    }
    async rename(name) {
      const answer = await callHost('note.rename', [this.path, name])
      return answer && typeof answer === 'object' ? hydrate(answer) : this
    }
    async delete() {
      return callHost('note.delete', [this.path])
    }
  }

  class TFolder extends TAbstractFile {
    constructor(path, name) {
      super(path, name ?? basenameOf(path))
    }
    isFolder() {
      return true
    }
    get children() {
      const prefix = this.path === '' ? '' : this.path + '/'
      const built = []
      for (const note of index.notes) {
        if (note.path.startsWith(prefix) && note.path.slice(prefix.length).indexOf('/') === -1) built.push(fileOf(note))
      }
      for (const folder of index.folders) {
        if (folder.path !== this.path && folder.path.startsWith(prefix) && folder.path.slice(prefix.length).indexOf('/') === -1) {
          built.push(folderOf(folder))
        }
      }
      return built
    }
  }

  const fileOf = (data) => {
    if (!data) return null
    const known = instances.get(data.path)
    if (known instanceof TFile) return known
    const built = new TFile(data)
    instances.set(data.path, built)
    return built
  }

  const folderOf = (data) => {
    if (!data) return null
    const path = data.path ?? ''
    const known = instances.get(path)
    if (known instanceof TFolder) return known
    const built = new TFolder(path, data.name ?? basenameOf(path))
    instances.set(path, built)
    return built
  }

  // Hydration from the wire: the worker's plain records become instances of the classes above, so
  // \`instanceof tp.obsidian.TFile\` and \`instanceof tp.obsidian.TFolder\` answer for real.
  const hydrate = (data) => {
    if (data === null || typeof data !== 'object') return null
    if (data.kind === 'folder' || (data.children !== undefined && data.basename === undefined)) return folderOf(data)
    return fileOf(data)
  }

  // \`tp.file.find_tfile\` takes whatever the template wrote and answers one file, or null.
  //
  // Four shapes have to work because templates write all four: the exact stored path, the path without
  // \`.md\`, a bare basename, and a bare title. The second one is the trap — \`withoutExtension\` answers a
  // *name*, so comparing it against a link that carries a folder (\`Reading/Target\`) never matches, and a
  // lookup that looks correct for root-level notes fails silently for everything filed away.
  const findByTitle = (title) => {
    const wanted = normalizePath(title)
    if (!wanted) return null
    // Library templates are searched by the same three readings, in their own list and after the notes, so
    // a row and a template that read the same name resolve to the note. The index the run arrived with
    // normally holds the projected \`Templates/<name>.md\` row already; the separate list is what keeps a
    // template addressable when the page left it out of the index but sent its body.
    const found = matchEntry(index.notes, wanted) ?? matchEntry(index.templates, wanted)
    return found ? fileOf(found) : null
  }

  const matchEntry = (entries, wanted) => {
    const nameOf = (path) => basenameOf(withoutExtension(path))
    const withExtension = wanted.endsWith('.' + MARKDOWN) ? wanted : wanted + '.' + MARKDOWN
    return entries.find((entry) => entry.path === wanted || entry.path === withExtension)
      ?? entries.find((entry) => nameOf(entry.path) === nameOf(wanted))
      ?? entries.find((entry) => entry.title === nameOf(wanted))
  }

  // \`tp.file.exists()\` and \`tp.file.find_tfile()\` with no argument: upstream hands the argument to
  // Obsidian's \`normalizePath\`, which throws on anything that is not a string. The empty string is left
  // alone, because upstream normalizes it and then genuinely looks for nothing and finds nothing.
  const requirePath = (member, value) => {
    if (typeof value !== 'string') throw hostError('path-invalid', 'tp.' + member)
    return normalizePath(value)
  }

  // How deep the current \`tp.file.include\` chain is. One counter per run, the way upstream holds it on
  // the module rather than passing it down.
  let includeDepth = 0

  // Upstream's second counter (\`InternalModuleFile.ts:22\`), kept separate from the inclusion one exactly as
  // it is there: a \`create_new\` nested inside an \`include\` is not the same recursion as ten includes.
  let createNewDepth = 0

  // The level the render being asked for sits at, counting from 1 — the \`depth\` field of
  // \`RenderIncludeRequest\` in \`../protocol.ts\`. The two counters are summed because they are the only two
  // ways this run can hold a render outstanding at once, and the number describes this run's own stack. The
  // page sums this field with the level it started each nested run at, which is how \`MAX_TEMPLATE_DEPTH\`
  // holds across the chain: each interpreter sees only its own counters, and the depth field is the only
  // way one run's stack reaches the next one's host.
  const renderDepth = () => includeDepth + createNewDepth

  // Asking the page to render one thing into text. This is the half the worker cannot do for itself: it holds
  // no parser and one interpreter per run, so a nested run is started on the page and answered finished.
  // The request is \`RenderIncludeRequest\`: a \`source\` naming a note (with its subpath) or raw text, this
  // run's own stack level, and \`asCreate\` when the render fills a note being created.
  const renderIncluded = async (source, asCreate) => {
    const request = { source, depth: renderDepth() }
    if (asCreate) request.asCreate = asCreate
    const answer = await callHost('note.renderInclude', [request])
    if (!answer || typeof answer !== 'object' || typeof answer.content !== 'string') {
      throw hostError('render-failed', 'note.renderInclude')
    }
    return answer.content
  }

  // \`RenderIncludeRequest\` names a subpath \`{ kind, text }\` and calls a block reference \`block\`, where
  // Obsidian's \`parseLinktext\` — which \`tp.obsidian.parseLinktext\` hands out unchanged — says
  // \`{ type, target }\` and \`block-id\`. Translated here, so the page is spoken to once in its own shape.
  const wireSubpath = (subpath) => (subpath
    ? { kind: subpath.type === 'block-id' ? 'block' : 'heading', text: subpath.target }
    : null)

  // \`tp.file.include\`: upstream resolves the link, reads the file and then *parses the result again* so the
  // commands inside it run (\`InternalModuleFile.ts:158-227\`). Handing back the stored text was the
  // placeholder for the render call that did not exist yet; it is now one call, which is also the only place
  // a \`#Heading\` or a \`#^block\` slice can be cut — upstream cuts it from the note's parse positions
  // (\`:199-211\`), and the snapshot deliberately does not carry those.
  const includeFile = async (include_link) => {
    if (includeDepth >= DEPTH_LIMIT) throw hostError('template-recursion', 'tp.file.include')
    includeDepth += 1
    try {
      const found = includeTargetOf(include_link)
      return await renderIncluded({ kind: 'note', path: found.path, subpath: wireSubpath(found.subpath) })
    } finally {
      includeDepth -= 1
    }
  }

  const includeTargetOf = (include_link) => {
    if (include_link instanceof TFile) {
      return { path: requirePath('file.include', include_link.path), subpath: null }
    }
    const text = String(include_link ?? '')
    const match = LINK_PATTERN.exec(text)
    if (match === null) throw hostError('path-invalid', 'tp.file.include')
    const parsed = parseLinktext(match[1])
    const found = findByTitle(normalizePath(parsed.path))
    if (!found) throw hostError('note-not-found', text)
    return { path: found.path, subpath: parsed.subpath }
  }

  // The folder half of \`tp.file.create_new\`, read the way upstream reads it:
  // \`folder instanceof TFolder ? folder.path : folder\` (\`Templater.ts:169\`). No folder at all is the tree
  // root here, which is upstream's \`root\` reading of the \`newFileLocation\` setting (\`:141-164\`): that
  // setting is the reader's, the frozen contract carries no field for it, and guessing a default folder the
  // page could not name would be worse than filing at the root.
  const folderPathOf = (folder) => {
    if (folder === undefined || folder === null || folder === '') return ''
    if (folder instanceof TFolder) return normalizePath(folder.path)
    if (typeof folder === 'string') return normalizePath(folder)
    throw hostError('path-invalid', 'tp.file.create_new.folder')
  }

  // The path a new note lands on: the folder, the name, and \`.md\` exactly once. Upstream asks Obsidian for
  // an unused path (\`Templater.ts:170-173\`); this app refuses a taken one (\`note-conflict\`, in
  // \`host/page-host.ts\`), so the answer here is the path that was asked for and nothing else. A \`filename\`
  // that carries folders is legal — upstream's own spec files a note at \`notes/sub/leaf-note\` from that one
  // argument (\`file.e2e.ts:1340\`).
  const createPathOf = (folder, filename) => {
    const parent = folderPathOf(folder)
    const wanted = filename ? requirePath('file.create_new', filename) : 'Untitled'
    const combined = normalizePath(parent + '/' + wanted)
    // A name that leaves nothing behind is a mistake in the template, not a note called after its folder.
    if (!wanted || !combined) throw hostError('path-invalid', 'tp.file.create_new')
    return extensionOf(combined).toLowerCase() === MARKDOWN ? combined : combined + '.' + MARKDOWN
  }

  // What one \`create_new\` template argument means: a path to render, or text to render as written.
  //
  // Upstream renders a \`TFile\` it can read (\`Templater.ts:194-203\`) and treats any other argument as the
  // template text itself (\`:204-214\`) — a string is never a name there. This app keeps library templates as
  // rows rather than files, so a string that names one of *those* is read as that row: it is the one case
  // where taking a string for a name is what the reader meant. Anything else stays text, including a string
  // that matches a note, so \`create_new('TODO', 'x')\` cannot silently copy the reader's TODO note.
  //
  // \`null\` is upstream's answer for an argument that is neither: its \`errorWrapper\` around the create and
  // around the render (\`:168-188\`, \`:200-220\`) turns either failure into \`undefined\`, which is why the
  // reference signature reads \`TFile | undefined\`. Naming it beats inventing a code no template was written
  // against.
  const templateSourceOf = (template) => {
    if (template instanceof TFile) {
      const path = requirePath('file.create_new', template.path)
      if (!path) throw hostError('path-invalid', 'tp.file.create_new')
      return { path }
    }
    if (typeof template !== 'string') return null
    const wanted = normalizePath(template)
    const found = wanted ? matchEntry(index.templates, wanted) : null
    return found ? { path: found.path } : { text: template }
  }

  // \`tp.file.create_new(template, filename = 'Untitled', open_new = false, folder?)\` — the parameter names,
  // their order and their defaults are upstream's (\`InternalModuleFile.ts:62-94\`), and the work they drive is
  // \`Templater.ts:134-253\).
  const createNewFile = async (template, filename = 'Untitled', open_new = false, folder) => {
    createNewDepth += 1
    if (createNewDepth > DEPTH_LIMIT) {
      // Upstream zeroes the counter on the way out rather than unwinding it (\`:75-80\`), so a run that
      // survives the rejection can create again. Kept, because the next call's answer is all a template can
      // observe of the difference.
      createNewDepth = 0
      throw hostError('template-recursion', 'tp.file.create_new')
    }
    try {
      const source = templateSourceOf(template)
      if (source === null) return undefined
      // The path is worked out before anything is rendered, so a name the page cannot use cannot also cost a
      // nested run.
      const path = createPathOf(folder, filename)
      // Rendering before creating is the port's order, not upstream's: upstream creates an empty file,
      // renders into it and deletes the file when the render fails (\`Templater.ts:216-220\`). The page's
      // \`note.create\` takes the body, so a failed render leaves no note behind.
      //
      // Both shapes of the template argument render, which is upstream's rule: a file row is read and
      // re-parsed, and a raw string is parsed as the template text itself (\`Templater.ts:194-214\`) —
      // \`create_new('Total: <% 1 + 1 %>', …)\` stores \`Total: 2\`, not the markup. \`asCreate\` carries the
      // note being made, so the child run reads \`tp.file.*\` as that note and \`tp.config.run_mode\` as
      // create-new; \`templatePath\` names the source row when there is one, which is upstream's
      // \`template_file\` for a file-sourced create and its \`undefined\` for a text-sourced one.
      const asCreate = { path, title: withoutExtension(basenameOf(path)) }
      if (source.path !== undefined) asCreate.templatePath = source.path
      const content = await renderIncluded(
        source.path === undefined ? { kind: 'text', text: source.text } : { kind: 'note', path: source.path, subpath: null },
        asCreate)
      const answer = await callHost('note.create', [path, content])
      const created = answer && typeof answer === 'object' ? hydrate(answer) : null
      // No row came back: upstream's \`created_note == null\` branch, which answers \`undefined\` rather than
      // throwing (\`Templater.ts:186-188\`).
      if (!created) return undefined
      // Upstream opens the note it made and, when there is no leaf to open it in, logs and answers
      // \`undefined\` even though the note exists (\`Templater.ts:229-234\`). Here the page holds the leaves,
      // so its own refusal travels as a code instead of being logged away.
      if (open_new) await callHost('note.open', [created.path])
      return created
    } finally {
      createNewDepth -= 1
    }
  }

  // The path the page put the note at, read off the row it answered with. \`rename\` and \`move\` both answer an
  // empty string upstream (\`InternalModuleFile.ts:248\` and \`:295\`) — the signature says \`Promise<string>\`
  // and the value says nothing — so the port answers the path, which is the only way a template can tell its
  // reader where the note went.
  const movedPathOf = (method, answer) => {
    if (!answer || typeof answer !== 'object' || typeof answer.path !== 'string') {
      throw hostError('render-failed', method)
    }
    return answer.path
  }

  // \`tp.file.rename(new_title)\` (\`InternalModuleFile.ts:279-297\`): the folder stays and the name moves.
  const renameFile = async (new_title) => {
    // Upstream tests these three characters, and nothing else, before it touches a file (\`:281\`), and a
    // non-string argument fails there the same way (calling \`.match\` on one is a TypeError). Here both read
    // \`path-invalid\` with the member named, because the value is the reader's text and the code is ours.
    if (typeof new_title !== 'string' || FORBIDDEN_IN_NAME.test(new_title)) {
      throw hostError('path-invalid', 'tp.file.rename')
    }
    const file = target()
    if (!file) throw hostError('note-not-found', 'tp.file.rename')
    // Upstream rebuilds \`parent.path + '/' + new_title + '.' + extension\` itself (\`:288-290\`); here
    // \`note.rename\` is handed the note's current path and one new name and keeps it in its folder, because
    // the page is the half that owns paths (\`host/page-host.ts\`). \`tp.file.title\` is unaffected either way:
    // upstream freezes the basename when it builds the namespace (\`:53\`, \`create_dynamic_templates\`), and
    // this port froze it at install.
    const answer = await callHost('note.rename', [file.path, new_title])
    const renamedPath = movedPathOf('note.rename', answer)
    // The live file object is what a rename changes in Obsidian, so a later \`tp.file.path(true)\` in the same
    // template reads the new path. \`tp.file.title\` is a separate, frozen value, which is the half upstream's
    // own spec pins as staying.
    if (file === target()) config.target_file = hydrate(answer)
    return renamedPath
  }

  // \`tp.file.move(new_path, file_to_move?)\` (\`InternalModuleFile.ts:235-250\`): move, rename, or both, of the
  // run's own note or of the file the template handed it.
  const moveFile = async (new_path, file_to_move) => {
    const wanted = requirePath('file.move', new_path)
    if (!wanted) throw hostError('path-invalid', 'tp.file.move')
    const file = file_to_move instanceof TFile ? file_to_move : target()
    if (!file) throw hostError('note-not-found', 'tp.file.move')
    // The moved note's own extension is appended to whatever the template wrote (\`:238\), whose spec pins
    // \`move("notes/moved.txt")\` landing on \`notes/moved.txt.md\` — \`file.e2e.ts:989-1002\`), so the append
    // stays unconditional. The fallback for an empty extension is upstream's own (\`Templater.ts:167\`).
    const destination = normalizePath(wanted + '.' + (file.extension || MARKDOWN))
    // The missing destination folders are the page's to create: upstream makes them itself (\`:239-246\`) in
    // one \`vault.createFolder\`, which \`host/page-host.ts\` walks segment by segment. Upstream's "absolute
    // path" half has nothing to answer here — this app has no disk, only the tree — so the template's path is
    // the virtual path, the same reading \`tp.file.path\` gives.
    const answer = await callHost('note.move', [file.path, destination])
    const movedPath = movedPathOf('note.move', answer)
    if (file === target()) config.target_file = hydrate(answer)
    return movedPath
  }
`
