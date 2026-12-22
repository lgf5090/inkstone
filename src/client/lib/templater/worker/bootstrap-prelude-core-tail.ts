export const PRELUDE_CORE_TAIL = `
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
