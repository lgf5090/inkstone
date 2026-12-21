/** 模板沙箱预置脚本：运行上下文、文件类、路径与渲染辅助。 */
export const PRELUDE_CORE = `(() => {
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

  const hooks = []

  const config = { run_mode: 0, target_file: null, active_file: null, template_file: null }

  // The cancel rules differ per call and come from upstream: prompt and suggester yield null,
  // multi_suggester yields an empty list. A template that never mentions cancellation still has to get the
  // answer Templater would have given it.
  const settle = async (pending, throwOnCancel, fallback) => {
    try {
      return await pending
    } catch (error) {
      if (error && error.code === 'prompt-cancelled') {
        if (throwOnCancel) throw error
        return fallback
      }
      throw error
    }
  }

  // Display text is what the wire carries, so the page is sent labels and the answer is mapped back to the
  // item by position. Two items shown identically resolve to the first, which is what upstream's suggester
  // does with a duplicate row too.
  const labelsOf = (text_items, list) => list.map((item, position) => (typeof text_items === 'function'
    ? String(text_items(item))
    : String((text_items ?? [])[position] ?? item)))

  const labelOf = (list, labels, item) => {
    const position = list.indexOf(item)
    return position === -1 ? String(item) : labels[position]
  }

  // \`tp.system.suggester(text_items, items, throw_on_cancel = false, placeholder = "", limit?,
  // default_value?)\` — the positional order and the defaults are upstream's, and the answer is the *item*,
  // not the row the reader clicked.
  const suggester = async (text_items, items, throw_on_cancel = false, placeholder = '', limit, default_value) => {
    const list = Array.isArray(items) ? items : []
    const labels = labelsOf(text_items, list)
    const answer = await settle(callHost('system.suggester', [{
      kind: 'suggest',
      title: '',
      values: labels,
      limit: typeof limit === 'number' ? limit : undefined,
      placeholder: String(placeholder),
      defaultValue: default_value === undefined ? undefined : labelOf(list, labels, default_value),
      throwOnCancel: throw_on_cancel === true,
    }]), throw_on_cancel === true, null)
    if (typeof answer !== 'string') return answer
    const position = labels.indexOf(answer)
    return position === -1 ? answer : list[position]
  }

  // \`tp.system.multi_suggester(text_items, items, throw_on_cancel = false, title = "", limit?,
  // default_values?)\`. Upstream's fourth argument is a heading here and a placeholder for the single
  // suggester, so the two are not interchangeable and each keeps its own field.
  const multiSuggester = async (text_items, items, throw_on_cancel = false, title = '', limit, default_values) => {
    const list = Array.isArray(items) ? items : []
    const labels = labelsOf(text_items, list)
    const picks = Array.isArray(default_values) ? default_values.map((one) => labelOf(list, labels, one)) : undefined
    const answer = await settle(callHost('system.multiSuggester', [{
      kind: 'multi-suggest',
      title: String(title),
      values: labels,
      limit: typeof limit === 'number' ? limit : undefined,
      defaultPicks: picks,
      throwOnCancel: throw_on_cancel === true,
    }]), throw_on_cancel === true, [])
    if (answer === null || answer === undefined) return []
    const chosen = Array.isArray(answer) ? answer : [answer]
    return chosen.map((one) => {
      const position = labels.indexOf(String(one))
      return position === -1 ? one : list[position]
    })
  }

  // The reader's own scripts, as the snapshot carried them in.
  //
  // This is the only place in the app that runs JavaScript the reader wrote. Upstream gets it into a callable
  // through the browser: \`UserScriptFunctions.ts:19-65\` wraps the body as
  // \`(function anonymous(require, module, exports){ … })\` and reads the function back off \`window\`. That door
  // is not open here and would not be allowed if it were — the app ships no \`unsafe-eval\`
  // (\`src/worker/lib/security-headers.ts\`) and the rule this whole package stands on is that reader code runs
  // only inside this interpreter. So the source travels in the snapshot and the engine evaluates it itself,
  // which is also why it has to: \`tp.user.<script>\` is synchronous in the template's eyes, and the answer a
  // host call brings back is JSON, so a script that exports a function or a closure could never cross it.
  //
  // The one deliberate difference from upstream is *what a script can see*. Upstream hands it a real
  // \`window\`; a script here sees only this interpreter, and the two names that would let it re-enter the run —
  // \`tp\` and \`tR\` — are parameters bound to \`undefined\`, so they shadow the globals for the whole body (plan
  // §D13's U7, which is the behaviour upstream has by accident of not putting \`tp\` on \`window\`).
  //
  // \`scripts.loaded\` is the per-run cache, and a run is the unit of validity: a note edited while a template
  // runs keeps the text the first access of that run saw, and the next run re-reads.
  const scripts = {
    allowed: false,
    /** Set when the page could not read the folder at all, which is not the same answer as a missing name. */
    unavailable: '',
    sources: new Map(),
    /** Every script's own module path back to its name, which is what a relative \`require\` lands on. */
    paths: new Map(),
    loaded: new Map(),
    /** The modules mid-evaluation, keyed by name, so a cycle can hand back what they export so far. */
    loading: new Map(),
  }

  // The two names a script may \`require\` that are not another script. There is no Node and no package
  // resolution inside the sandbox, so anything else — \`fs\`, \`crypto-js\`, a package name — is refused by name
  // rather than resolved to nothing.
  const SCRIPT_MODULE = (specifier) => specifier === 'moment' ? moment : specifier === 'obsidian' ? obsidian : null

  const folderOfPath = (path) => {
    const cut = path.lastIndexOf('/')
    return cut === -1 ? '' : path.slice(0, cut)
  }

  // \`./helper.js\` asked for from \`Scripts/x.js\` is \`Scripts/helper.js\`. \`normalizePath\` deliberately leaves
  // \`.\` and \`..\` alone because a note path is shown to the reader as written; here the segments have to be
  // walked, and a \`..\` that climbs past the root lands on a path no listed script owns — the set of paths is
  // exactly the folder the reader chose, which is what makes the walk safe instead of merely tidy.
  const resolveScriptPath = (fromPath, specifier) => {
    const walked = []
    for (const segment of (folderOfPath(fromPath) + '/' + specifier).split('/')) {
      if (segment === '' || segment === '.') continue
      if (segment === '..') {
        walked.pop()
        continue
      }
      walked.push(segment)
    }
    return walked.join('/')
  }

  // The message a script's own throw carries. Kept to one line and a length, because it is shown after the
  // translated label rather than instead of it, and a stack trace from inside a wasm interpreter is noise the
  // reader cannot act on — the path in front of it is the part that names the file to open.
  const oneLine = (text) => {
    const flat = String(text ?? '').split('\\n')[0].trim()
    return flat.length > 120 ? flat.slice(0, 120) : flat
  }

  const scriptFailureText = (path, error) => {
    if (error && typeof error === 'object' && typeof error.code === 'string') return null
    return path + ':' + oneLine(error && error.message ? error.message : error)
  }

  // An export is one function, or an object whose values are all functions — the two shapes upstream accepts
  // and the two a template can call (\`UserScriptFunctions.ts:122-152\`). Anything else is refused with the name
  // in it, because a script that exports a string would otherwise fail at the call site with no file to find.
  const exportSurface = (name, exported) => {
    if (!exported) throw hostError('script-load-failed', name + ':no-export')
    if (typeof exported === 'function') return exported
    if (typeof exported === 'object') {
      for (const key of Object.keys(exported)) {
        if (typeof exported[key] !== 'function') {
          throw hostError('script-load-failed', name + ':' + key + ':not-a-function')
        }
      }
      return exported
    }
    throw hostError('script-load-failed', name + ':export-invalid')
  }

  const loadScript = (name) => {
    if (scripts.loaded.has(name)) return scripts.loaded.get(name)
    // Two different refusals, and they must not be confused: a profile that was never given the right answers
    // \`capability-blocked\` (the template is the problem), and a reader whose folder does not hold that name
    // answers \`script-load-failed\` with the name in it (the script is the problem).
    if (!scripts.allowed) throw hostError('capability-blocked', 'tp.user.' + name)
    if (scripts.unavailable) throw hostError('user-scripts-unavailable', scripts.unavailable)
    const record = scripts.sources.get(name)
    if (!record) throw hostError('script-load-failed', name + ':not-found')
    // A script the page could not carry — too big for one run, or one of a folder past the count this run may
    // hold — arrives as a name with a reason instead of a text, so that the template which *names* it is the
    // run that fails, and not every template the folder belongs to.
    if (record.refusal) throw hostError(record.refusal.code, record.refusal.detail)
    const pending = scripts.loading.get(name)
    // A cycle gets the module as it stands, which is what CommonJS hands back and what a script that requires
    // its own caller expects. Upstream never resolved sibling scripts, so there is no behaviour to copy and
    // the rule is the one the module format itself has.
    if (pending !== undefined) return pending.exports
    const module = { exports: {} }
    const exportsObj = module.exports
    scripts.loading.set(name, module)
    try {
      const wrapper = new Function('tp', 'tR', 'require', 'module', 'exports', record.source + '\\n')
      wrapper(undefined, undefined, scriptRequireFor(name, record.path), module, exportsObj)
    } catch (error) {
      scripts.loading.delete(name)
      // A denial from a script this one required keeps its own code and its own name; anything else is
      // reported against the file the reader has to open.
      const text = scriptFailureText(record.path, error)
      if (text === null) throw error
      throw hostError('script-load-failed', text)
    }
    scripts.loading.delete(name)
    // \`exports.default\` first, then \`module.exports\`, exactly as upstream reads it (\`:120\`). The first read is
    // off the object the wrapper started with, so a script that replaced \`module.exports\` wholesale is not
    // asked for a \`default\` it never wrote, and one that exported an object with a \`default\` member among
    // others keeps that object rather than losing its members.
    const exported = exportsObj.default ?? module.exports
    const surface = exportSurface(name, exported)
    scripts.loaded.set(name, surface)
    return surface
  }

  const scriptRequireFor = (fromName, fromPath) => (specifier) => {
    // \`require(variable)\` says nothing about what is being asked for, and this app answers a question it
    // cannot read by refusing it, naming the script that wrote it.
    if (typeof specifier !== 'string' || specifier === '') {
      throw hostError('script-require-denied', fromName + ':dynamic')
    }
    const builtin = SCRIPT_MODULE(specifier)
    if (builtin) return builtin
    if (specifier[0] !== '.') throw hostError('script-require-denied', fromName + ':' + specifier)
    const target = resolveScriptPath(fromPath, specifier)
    // Node resolves \`./x\` to \`./x.js\` and a reader copying an upstream script may write either; both are
    // looked up among the scripts this run was given, so a missing sibling is refused rather than invented.
    const name = scripts.paths.get(target) ?? scripts.paths.get(target + '.js')
    if (name === undefined || name === null) throw hostError('script-require-denied', fromName + ':' + specifier)
    return loadScript(name)
  }

  // \`tp.user.<script>\` is loaded on the first thing the template does with it, and the value it hands back is
  // the script's own export — so an object export answers its members, which is the spelling upstream's docs
  // carry (\`tp.user.my_script.rename(text)\`) and the one a bare arrow function per key could not.
  //
  // Access itself does not throw for a name no script answers: upstream's namespace is a proxy that hands back
  // a callable for any key, so \`typeof tp.user.missing\` says \`function\` and only the call fails. Keeping that
  // is what lets a template check for a script the reader may not have installed, and a namespace that throws
  // on the check would turn a portable template into a broken one.
  const userNamespace = new Proxy({}, {
    get(_target, key) {
      if (typeof key === 'symbol') return undefined
      // A script named "then" is worth the false positive it causes; a namespace that answers "then" is
      // a thenable, and awaiting it — or any async path that passes tp.user through — calls into the
      // host and waits for a script the template never named.
      if (key === 'then' || key === 'catch' || key === 'finally') return undefined
      return scriptSurface(String(key))
    },
    has() {
      return false
    },
    ownKeys() {
      return []
    },
  })

  const scriptSurface = (name) => {
    const surface = new Proxy(function userScript() {}, {
      apply(_target, _thisArg, args) {
        const value = loadScript(name)
        if (typeof value !== 'function') throw hostError('not-supported', name + ':object-export')
        // \`this\` is left unset, which is what upstream's \`exportedFunction(...args)\` gives a script.
        return Reflect.apply(value, undefined, args)
      },
      get(_target, member) {
        if (typeof member === 'symbol') return undefined
        if (member === 'then' || member === 'catch' || member === 'finally') return undefined
        return loadScript(name)[member]
      },
      has(_target, member) {
        if (member === 'then' || member === 'catch' || member === 'finally') return false
        return Reflect.has(loadScript(name), member)
      },
    })
    return surface
  }

  // The marker text, exactly as upstream emits it: jumping is the parser's job, not the sandbox's, and a
  // template that is never rendered still has to leave the marker in its output.
  const cursorMarker = (order) => '<%' + ' tp.file.cursor(' + (order === undefined ? '' : order) + ') %>'

  // \`tp.file.cursor_append(content)\` (\`InternalModuleFile.ts:109-126\`): the text goes into the active editor
  // at the selection and the call hands back upstream's own empty string (\`:124\`), not a promise.
  // \`cursor.append\` is in the worker's \`SYNC_METHODS\` for exactly this — sent, remembered, and answered by
  // the page before the run is reported done — so a template writing
  // \`<% tp.file.cursor_append('x') %>\` cannot put \`[object Promise]\` into the reader's note. Upstream's
  // no-editor branch returns \`undefined\` (\`:118\`); here the page holds the editor, and its own answer says
  // whether anything was appended.
  const cursorAppend = (content) => {
    callHost('cursor.append', [{ text: String(content ?? '') }])
    return ''
  }

  const target = () => config.target_file

  // The basename the note has in the snapshot, which is what upstream's \`tp.file.title\` reads. The install
  // prefers the title the page froze for the run, because a note being created has no row to read from yet.
  const titleOf = () => (target() ? target().basename : '')

  // Upstream formats the note's own times and never falls back to the clock: with no target there is no
  // time to report, and answering \`Date.now()\` would be the invented data this layer may not print.
  const stamped = (member, key, format) => {
    const file = target()
    if (!file) throw hostError('note-not-found', 'tp.file.' + member)
    return moment(file.stat[key], 'YYYYMMDDHHMMSS').format(format)
  }

  const fileModule = {
    // Frozen at install, from the title the page decided before anything ran. Upstream reads
    // \`target_file.basename\` once, and its spec pins that a template renaming its own note still prints the
    // old title twice; a rename inside the run goes to the page and must not reach back in here.
    title: '',
    content: '',
    // An array, not a function: upstream's \`tags\` is a value on the object, and an array printed by a
    // template is its comma join — which is how \`#tag1,#tag2\` reaches the note, and how a note with no
    // tags prints nothing at all.
    tags: [],
    cursor: cursorMarker,
    creation_date: (format = 'YYYY-MM-DD HH:mm') => stamped('creation_date', 'ctime', format),
    last_modified_date: (format = 'YYYY-MM-DD HH:mm') => stamped('last_modified_date', 'mtime', format),
    // A note at the vault root has no folder to name, and upstream answers the empty string for it rather
    // than the root's own label.
    folder: (absolute = false) => {
      const parent = target() ? target().parent : null
      if (!parent) return ''
      return absolute ? parent.path : parent.name
    },
    // \`tp.file.path(true)\` is the vault-relative path, which this app has. The absolute half is not a
    // difference of degree: there is no vault directory on a disk, so the port answers the vault root as
    // \`/\` and the reference panel says so.
    path: (relative = false) => {
      const file = target()
      if (!file) throw hostError('note-not-found', 'tp.file.path')
      return relative ? file.path : '/' + file.path
    },
    exists: async (filepath) => {
      const answer = await callHost('note.exists', [requirePath('file.exists', filepath)])
      if (typeof answer !== 'boolean') throw hostError('render-failed', 'note.exists')
      return answer
    },
    find_tfile: (filename) => findByTitle(requirePath('file.find_tfile', filename)),
    include: includeFile,
    create_new: createNewFile,
    cursor_append: cursorAppend,
    move: moveFile,
    rename: renameFile,
    // The selection the run arrived with. Synchronous, as upstream's is: the page took it into the snapshot
    // before the program started, so a template writing \`<% tp.file.selection() %>\` without an \`await\` gets
    // text rather than \`[object Promise]\`, and a reader who drags over something else mid-run does not
    // change what the note says.
    selection: () => run.selection,
  }

  // Derived from Templater 2.26.0 (AGPL-3.0-only)
  // src/core/functions/internal_functions/date/InternalModuleDate.ts, with Inkstone adaptations. The only
  // deliberate change is where "now" comes from: the run's own instant rather than the live clock.
  const dateModule = {
    now: (format = 'YYYY-MM-DD', offset, reference, reference_format) => {
      let duration
      if (typeof offset === 'string') duration = moment.duration(offset)
      else if (typeof offset === 'number') duration = moment.duration(offset, 'days')
      return referenceOf(reference, reference_format, 'tp.date.now').add(duration).format(format)
    },
    tomorrow: (format = 'YYYY-MM-DD') => nowMoment().add(1, 'days').format(format),
    yesterday: (format = 'YYYY-MM-DD') => nowMoment().add(-1, 'days').format(format),
    weekday: (format = 'YYYY-MM-DD', weekday, reference, reference_format) => {
      // \`weekday\` takes no default, exactly as upstream: called with nothing, moment answers the getter
      // with a number and the \`.format\` after it is a TypeError — the parse error upstream's spec pins.
      // It is also locale-dependent, so this follows whichever locale the install selected.
      return referenceOf(reference, reference_format, 'tp.date.weekday').weekday(weekday).format(format)
    },
  }

  const referenceOf = (reference, reference_format, member) => {
    if (!reference) return nowMoment()
    // Upstream's own guard: a reference that will not read with the format it was given is a mistake in the
    // template, and a wrong date is worse than a failed run.
    if (!moment(reference, reference_format).isValid()) throw hostError('render-failed', member + '.reference')
    return moment(reference, reference_format)
  }

  const frontmatter = {}

  const webModule = {
    daily_quote: async (language) => {
      const answer = await callHost('web.dailyQuote', [quoteLanguage(language)])
      const record = answer && typeof answer === 'object' ? answer : null
      if (!record || typeof record.quote !== 'string' || typeof record.author !== 'string') {
        throw hostError('web-request-failed', 'web.dailyQuote')
      }
      return '> [!quote] ' + record.quote + '\\n> \\u2014 ' + record.author
    },
    // The first parameter is required here the way it is required upstream, although upstream's own
    // reference writes \`size?\`: the implementation is what a template runs, so it stays, and a missing
    // size simply leaves no size on the link.
    random_picture: async (size, query, include_size = false) => {
      const answer = await callHost('web.randomPicture', [query === undefined ? null : String(query)])
      const photo = answer && typeof answer === 'object' ? answer : null
      if (!photo || typeof photo.full !== 'string' || typeof photo.photog !== 'string' || typeof photo.photogUrl !== 'string') {
        throw hostError('web-request-failed', 'web.randomPicture')
      }
      let url = photo.full
      if (size && !include_size) {
        const wanted = String(size)
        if (wanted.includes('x')) {
          const parts = wanted.split('x')
          url = url.concat('&w=' + parts[0] + '&h=' + parts[1])
        } else {
          url = url.concat('&w=' + wanted)
        }
      }
      const alt = 'photo by ' + photo.photog + '(' + photo.photogUrl + ') on Unsplash'
      return include_size ? '![' + alt + '|' + String(size) + '](' + url + ')' : '![' + alt + '](' + url + ')'
    },
    // GET only, two parameters, and the second is a dot-separated walk into the response — upstream's
    // \`request(url, path?)\`. Upstream's outer catch flattens every failure to one sentence; here the
    // host's own code travels instead, and only the walk is reported by this layer.
    request: async (url, path) => {
      const answer = await callHost('web.request', [{ url: String(url ?? '') }])
      const data = jsonFromResponse(answer)
      if (!path || !data) return data
      return String(path).split('.').reduce((node, key) => {
        if (node && Object.prototype.hasOwnProperty.call(node, key)) return node[key]
        throw hostError('path-invalid', String(path))
      }, data)
    },
  }

  // Upstream's order: an explicit argument wins, then the reader's language, then English. The database
  // each code selects lives behind the page's proxy, which is also where an unregistered language falls
  // back to English, because that is where the URLs are.
  const quoteLanguage = (language) => {
    const given = typeof language === 'string' ? language.trim().toLowerCase() : ''
    if (given) return given
    const locale = typeof run.locale === 'string' ? run.locale.trim().toLowerCase() : ''
    return locale || 'en'
  }

  // The proxy answers \`{ status, ok, contentType, text }\`, so the body is \`text\` and the JSON is read
  // here, which is what upstream's \`response.json\` was for. A status outside 2xx is a failure: upstream's
  // own test is inverted and never fires, and the port plan records that this port is stricter on purpose.
  const jsonFromResponse = (answer) => {
    const response = answer && typeof answer === 'object' ? answer : null
    if (!response) throw hostError('web-request-failed', 'web.request')
    const status = typeof response.status === 'number' ? response.status : 0
    if (status < 200 || status > 299) throw hostError('web-request-failed', String(status))
    if (typeof response.text !== 'string') throw hostError('web-request-failed', 'web.request')
    try {
      return JSON.parse(response.text)
    } catch {
      throw hostError('web-request-failed', 'json')
    }
  }

`
