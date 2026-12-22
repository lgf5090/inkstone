/** Template sandbox prelude: Obsidian platform API, install entry, and returned handle. */
export const PRELUDE_OBSIDIAN = `  // A6: the platform flags, and only the ones this app can answer. Upstream runs inside the desktop or the
  // mobile app and reads the device; a template here runs in a browser tab that may be either, and the run's
  // context says nothing about which. The plan's answer is the fixed one: this is the desktop surface, and it
  // is not the packaged app. The rest of Obsidian's flags are about hardware the sandbox cannot see.
  const Platform = { isDesktop: true, isDesktopApp: false, isMobile: false, isMobileApp: false }

  // A6: Obsidian's \`requestUrl\`, over the one door this app has — the same-origin proxy behind
  // \`web.request\`, which is GET only. The other three request fields are refused by name rather than
  // dropped: a template that believed its POST had gone out would write a note about a result that never
  // happened. \`json\` answers null for a body that is not JSON, which is Obsidian's shape, not a swallowed
  // error: \`text\` still holds everything the far side said.
  const requestUrl = async (request) => {
    const given = request !== null && typeof request === 'object' ? request : null
    if (given === null) throw hostError('path-invalid', 'tp.obsidian.requestUrl')
    for (const member of ['method', 'headers', 'body']) {
      if (given[member] !== undefined) throw hostError('not-supported', 'tp.obsidian.requestUrl.' + member)
    }
    const url = typeof given.url === 'string' ? given.url : ''
    if (url.trim() === '') throw hostError('path-invalid', 'tp.obsidian.requestUrl.url')
    const answer = await callHost('web.request', [{ url }])
    const response = answer !== null && typeof answer === 'object' ? answer : null
    if (response === null) throw hostError('web-request-failed', 'web.request')
    const status = typeof response.status === 'number' ? response.status : 0
    const text = typeof response.text === 'string' ? response.text : ''
    const contentType = typeof response.contentType === 'string' ? response.contentType : ''
    const ok = typeof response.ok === 'boolean' ? response.ok : status >= 200 && status <= 299
    if (given.throw === true && !ok) throw hostError('web-request-failed', String(status))
    let parsed = null
    if (contentType.includes('json') || text.startsWith('{') || text.startsWith('[')) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
    }
    // No \`arrayBuffer\`: the proxy carries text and refuses anything past its size limit, so there is no
    // binary this build could hand back, and a half-empty one would read as a downloaded file.
    return { status, ok, headers: { 'content-type': contentType }, text, json: parsed }
  }

  // \`tp.obsidian\`: the classes the interpreter defines, the pure text helpers, the platform flags and the one
  // request door. The four \`app\` objects are assembled above and installed beside this, so \`tp.app === app\`
  // and \`tp.obsidian === obsidian\` hold — which is what the upstream documentation's own examples assume, and
  // what makes \`obsidian.TFile\` the same class \`tp.obsidian.TFile\` is.
  //
  // Everything the app genuinely offers is on the table; anything else answers a call that throws, because
  // a template reading \`tp.obsidian.MarkdownView\` would otherwise get \`undefined\` and fail somewhere far
  // away from the reason. The name in the error is the member the template wrote.
  const obsidianMembers = {
    TAbstractFile,
    TFile,
    TFolder,
    normalizePath,
    parseLinktext,
    getAllTags,
    getFrontMatterInfo,
    parseYaml,
    stringifyYaml,
    requestUrl,
    Platform,
    Notice: noticeUnsupported,
  }

  const obsidian = new Proxy(obsidianMembers, refuseUnknown('tp.obsidian'))

  const app = new Proxy({ vault, metadataCache, workspace, fileManager }, refuseUnknown('tp.app'))

  tp.obsidian = obsidian
  tp.app = app
  tp.moment = moment

  // \`install\` is handed the snapshot as one JSON string rather than a marshalled object: the payload is
  // built on the host side with \`context.newString(JSON.stringify(...))\`, and reading \`data.notes\` off
  // that string would answer \`undefined\` for every field — which does not throw here, it quietly
  // installs an empty run and makes \`tp.config.target_file\` null. So it is parsed first and loudly.
  const install = (encoded) => {
    const data = typeof encoded === 'string' ? JSON.parse(encoded) : encoded
    run.startedAt = typeof data.startedAt === 'number' ? data.startedAt : 0
    run.locale = typeof data.locale === 'string' ? data.locale : ''
    run.selection = typeof data.selection === 'string' ? data.selection : ''
    installScripts(data)
    index.notes = Array.isArray(data.notes) ? data.notes : []
    index.folders = Array.isArray(data.folders) ? data.folders : []
    index.templates = Array.isArray(data.templates) ? data.templates : []
    index.target = data.target ?? null
    index.active = data.active ?? null
    index.template = data.template ?? null
    config.run_mode = typeof data.runMode === 'number' ? data.runMode : 0
    config.target_file = hydrate(index.target)
    config.active_file = hydrate(index.active)
    config.template_file = hydrate(index.template)
    // The frozen title: the page decides it before anything runs, because a create-new note has no row yet
    // and a renamed one must still answer what it was called when the template opened. Falling back to the
    // target's own basename is the case where the page had nothing to say.
    fileModule.title = typeof data.frozenTitle === 'string' && data.frozenTitle ? data.frozenTitle : titleOf()
    fileModule.content = typeof data.targetContent === 'string' ? data.targetContent : ''
    fileModule.tags = target() ? target().tags.map(withTagMark) : []
    fillFrontmatter()
    return true
  }

  // The scripts this run may reach, read off the snapshot's JSON.
  //
  // Every table is emptied first. A run owns one interpreter, but nothing in this file promises that a
  // second \`install\` never happens in the same context, and a reader's scripts answering a later run that
  // was never given them would be the one failure mode this half of the door cannot have.
  //
  // A name the page carried twice is not settled here: \`host/user-scripts.ts\` refuses the collision before a
  // snapshot is built, because "two files claim this name" is only useful to a reader when it names both.
  const installScripts = (data) => {
    scripts.allowed = data.userScriptsAllowed === true
    scripts.unavailable = typeof data.userScriptsUnavailable === 'string' ? data.userScriptsUnavailable : ''
    scripts.sources.clear()
    scripts.paths.clear()
    scripts.loaded.clear()
    scripts.loading.clear()
    const records = Array.isArray(data.userScripts) ? data.userScripts : []
    for (const record of records) {
      if (!record || typeof record.name !== 'string' || record.name === '') continue
      const path = typeof record.path === 'string' && record.path !== '' ? record.path : record.name + '.js'
      scripts.paths.set(path, record.name)
      const refusal = record.refusal
      if (refusal && typeof refusal.code === 'string' && refusal.code !== '') {
        scripts.sources.set(record.name, {
          path: path,
          refusal: { code: refusal.code, detail: typeof refusal.detail === 'string' ? refusal.detail : path },
        })
        continue
      }
      scripts.sources.set(record.name, { path: path, source: typeof record.source === 'string' ? record.source : '' })
    }
  }

  // \`tp.frontmatter\` is the target's parsed frontmatter, key for key, and nothing else — upstream builds
  // it from the metadata cache of exactly that file, so a key a note does not have is \`undefined\` and a
  // template printing it writes the word out.
  const fillFrontmatter = () => {
    const source = target() && target().frontmatter && typeof target().frontmatter === 'object'
      ? target().frontmatter
      : {}
    for (const key of Object.keys(frontmatter)) delete frontmatter[key]
    for (const key of Object.keys(source)) {
      // \`defineProperty\` rather than an assignment, because that is what the \`Object.fromEntries\` upstream
      // uses does: a note whose frontmatter has a \`__proto__\` key gets a key, not a new prototype.
      Object.defineProperty(frontmatter, key, {
        value: source[key],
        writable: true,
        enumerable: true,
        configurable: true,
      })
    }
  }
  return { install, hydrate, jsonToValue, hostError, TFile, TFolder, tp, app, obsidian, hooks, config }
})()`
