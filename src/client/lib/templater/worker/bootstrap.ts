/**
 * The world a template sees, and nothing else.
 *
 * QuickJS gives an interpreter the standard library and no environment: no `window`, no `fetch`, no
 * `Worker`, no filesystem, no `require`. That is the whole reason this package exists instead of `new
 * Function` — but the namespace Templater's language promises still has to be *built*, and built so that
 * the nine names a template may speak are the only names it may speak. Everything here is therefore in
 * service of one list: `tp`, `app`, `obsidian`, `moment`, `console`, `TFile`, `TFolder`, `tR`, `__host`.
 * Helpers live inside the prelude's own closure and are handed back to TypeScript as handles that were
 * never assigned to a global, so "and only that" is a property of the machine rather than a claim in a
 * comment: `bootstrap.test.ts` reads the difference between an empty context's globals and this one's and
 * asserts that the difference is exactly those nine names.
 *
 * Three things are VM-side by necessity rather than preference.
 *
 * - `TFile`/`TFolder` are classes *defined inside the interpreter*, and host data is hydrated into them.
 *   Upstream's own documentation tells template authors to write `x instanceof tp.obsidian.TFolder`, and a
 *   host-side class handed over as a handle would make that test silently false — prototype chains do not
 *   cross the boundary. Hydrating from plain records is also what keeps a store handle out of the box.
 * - `moment` is loaded as source text, not as a host import. Its UMD wrapper attaches itself to `this`, and
 *   the locale file reads `global.moment` afterwards, so the core has to be evaluated first and both have
 *   to run in global code, where `this` is the interpreter's own global object. A template's
 *   `moment().format('Do MMMM')` and `tp.date` then share one instance, which is the only way chained
 *   calls, ISO durations and Chinese month names behave the way the reference panel says they do.
 * - The note index travels as one JSON table. `tp.config.target_file`, `folder.children` and lookup by
 *   title are synchronous in Obsidian, so they cannot be a round trip to the page; the snapshot the run
 *   arrived with already holds them, and hydrating on demand keeps a large vault off the heap until a
 *   template actually asks for it.
 */
import momentCoreSource from 'moment/min/moment.min.js?raw'
import momentZhCnSource from 'moment/locale/zh-cn.js?raw'
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten-core'
import type { TemplateRunContext } from '../protocol'
import { capabilitiesFor } from '../protocol'
import type { VmMarshalling } from './host-bindings'
import { MAX_LOG_CHARS, MAX_LOG_LINES } from '../limits'

import { PRELUDE_CORE } from './bootstrap-prelude-core'
import { PRELUDE_TP } from './bootstrap-prelude-tp'
import { PRELUDE_VAULT } from './bootstrap-prelude-vault'
import { PRELUDE_OBSIDIAN } from './bootstrap-prelude-obsidian'

/**
 * The namespace, as one self-contained expression.
 *
 * It evaluates to an object of the things TypeScript needs to reach, and it installs nothing itself: the
 * caller assigns each allowed name onto the global. So the prelude's internals — `hostError`, the index
 * table, the hook list, `jsonToValue` — are not globals and cannot be named by a template, while the
 * classes and wrappers that *are* exposed reach them through the closure.
 *
 * No part of this string is ever built from template text or from snapshot data. Values cross as JSON
 * through `jsonToValue`, which is why this file can be read as trusted code rather than as an injection
 * point.
 */
const PRELUDE = PRELUDE_CORE + PRELUDE_TP + PRELUDE_VAULT + PRELUDE_OBSIDIAN

/** The names the prelude itself provides; `console`, `moment` and `tR` are installed by this module. */
const PRELUDE_NAMES = ['tp', 'app', 'obsidian', 'TFile', 'TFolder'] as const

/**
 * The nine names a template may speak, and no others.
 *
 * Exported because `bootstrap.test.ts` compares this against the globals an empty context has, which is
 * how "and only that" stays true when somebody adds a helper to the prelude next year.
 */
export const TEMPLATE_GLOBAL_NAMES = ['tp', 'app', 'obsidian', 'moment', 'console', 'TFile', 'TFolder', 'tR', '__host'] as const

/** What `bootstrap.ts` hands the interpreter, and what it hands back to `vm.ts`. */
export interface Bootstrap extends VmMarshalling {
  /** Put `__host` where the prelude's classes can reach it, then seed the snapshot it reads. */
  install: (args: { snapshot: TemplateRunContext; host: QuickJSHandle }) => void
  /** The rendered text the program left in the global `tR`, used when it returned no string. */
  readOutput: () => string
  /** How many callbacks `tp.hooks.on_all_templates_executed` kept. */
  hookCount: () => number
  /** One hook, as a handle the caller owns and must dispose. */
  hookHandle: (index: number) => QuickJSHandle
  /**
   * A host-side note/folder record, turned into an instance of the class the interpreter owns.
   *
   * A ported module that answers `tp.app.vault.getAbstractFileByPath` gets a plain record out of the
   * snapshot and must hand back something `instanceof tp.obsidian.TFile` accepts; building the VM object
   * anywhere else would put a second, incompatible definition of the class in play.
   */
  hydrate: (value: unknown) => QuickJSHandle
  /** Lines the run printed, and lines the budget made drop. */
  logCount: () => number
  suppressedLines: () => number
  dispose: () => void
}

export interface BootstrapOptions {
  context: QuickJSContext
  /** Where a template's `console` output goes. The worker prints it; a test records it. */
  log: (level: string, text: string) => void
  locale: string
}

/**
 * Build the namespace inside a fresh context.
 *
 * Order matters twice over and both are load-bearing. moment's core must be evaluated before its locale,
 * because the locale's UMD fallback reads `global.moment`; and the prelude must be evaluated before the
 * snapshot is installed, because installing hydrates the target note into a class the prelude defines.
 */
export function createBootstrap(options: BootstrapOptions): Bootstrap {
  const { context, locale } = options
  const tracked: QuickJSHandle[] = []
  let logs = 0
  let suppressed = 0

  evaluate(momentCoreSource, 'moment-core.js')
  evaluate(momentZhCnSource, 'moment-locale-zh-cn.js')
  // The locale decides month names, weekday names and where a week starts, so it is set before anything
  // can read a date. `zh-CN` in any of its spellings takes the bundled Chinese locale; everything else
  // stays on moment's built-in English.
  selectLocale(locale.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en')

  const internal = unwrapEvaluated(context, context.evalCode(PRELUDE, 'bootstrap.js'))
  tracked.push(internal)

  for (const name of PRELUDE_NAMES) {
    const handle = context.getProp(internal, name)
    tracked.push(handle)
    context.setProp(context.global, name, handle)
  }

  // `tR` is the output accumulator. The compiled program declares its own `tR` inside the async function
  // body, which shadows this one; the global exists so an execution command can read and write `tR`
  // whichever way the compiler scoped it, and `readOutput` is only consulted when the program's own
  // resolved value is not a string.
  const emptyOutput = context.newString('')
  context.setProp(context.global, 'tR', emptyOutput)
  emptyOutput.dispose()

  const consoleHandle = buildConsole()
  tracked.push(consoleHandle)
  context.setProp(context.global, 'console', consoleHandle)

  // moment attached itself to the interpreter's global as a side effect of its UMD wrapper, so the exported
  // name is read back from there rather than reconstructed, and `tp.moment` is the same function.
  const momentHandle = context.getProp(context.global, 'moment')
  tracked.push(momentHandle)

  const hooksHandle = context.getProp(internal, 'hooks')
  tracked.push(hooksHandle)

  /** `JSON.parse(text)` inside the interpreter, from a string the host just made. */
  function toValue(value: unknown): QuickJSHandle {
    const text = context.newString(JSON.stringify(value ?? null) ?? 'null')
    return callInternal('jsonToValue', [text])
  }

  /**
   * One call of a prelude function, with the arguments handed over.
   *
   * `callFunction` consumes its argument handles and hands back a result the caller owns — measured rather
   * than assumed, because a wrong guess here is a double free inside the interpreter, which traps the
   * whole worker rather than reporting an error.
   */
  function callInternal(name: string, args: QuickJSHandle[]): QuickJSHandle {
    const fn = context.getProp(internal, name)
    const result = context.callFunction(fn, context.undefined, args)
    fn.dispose()
    if (result.error) {
      result.error.dispose()
      throw new TemplaterBootstrapError('render-failed', `bootstrap.${name}`)
    }
    return result.value
  }

  return {
    install({ snapshot, host }) {
      context.setProp(context.global, '__host', host)
      const payload = context.newString(JSON.stringify({
        notes: snapshot.index,
        folders: snapshot.folders,
        templates: snapshot.libraryTemplates.map((template) => virtualTemplate(template, snapshot.index)),
        target: withPath(snapshot.target, snapshot.index),
        active: withPath(snapshot.active, snapshot.index),
        template: virtualTemplate(snapshot.template, snapshot.index),
        runMode: runModeNumber(snapshot.mode),
        targetContent: snapshot.target?.content ?? '',
        // Four things the prelude cannot derive for itself: the instant every date in the run is measured
        // from, the title the page froze before anything ran, the reader's language, which is what an
        // argument-less `tp.web.daily_quote` resolves to, and the selection the reader had made.
        startedAt: snapshot.startedAt,
        frozenTitle: snapshot.frozenTitle,
        locale: snapshot.locale,
        selection: snapshot.selection,
        // The scripts arrive as data rather than as a door: the interpreter is the only thing allowed to
        // evaluate them, and `userScriptsAllowed` says whether this run was given the right at all, which is
        // a different answer from "the folder holds no script by that name" and reads as one otherwise.
        userScripts: snapshot.userScripts,
        userScriptsUnavailable: snapshot.userScriptsUnavailable,
        userScriptsAllowed: capabilitiesFor(snapshot.capabilities).userScripts,
      }))
      // `install` returns `true`; the handle is this side's to free, and the result of a failed install is
      // a run that never starts, which the caller reports.
      callInternal('install', [payload]).dispose()
    },
    toValue,
    error(code, detail) {
      const args = [context.newString(code)]
      if (detail !== undefined && detail !== '') args.push(context.newString(detail))
      return callInternal('hostError', args)
    },
    hydrate(value) {
      return callInternal('hydrate', [toValue(value)])
    },
    readOutput() {
      const global = context.global
      const accumulated = context.getProp(global, 'tR')
      const text = context.typeof(accumulated) === 'string' ? context.getString(accumulated) : ''
      accumulated.dispose()
      return text
    },
    hookCount() {
      const length = context.getProp(hooksHandle, 'length')
      const count = context.getNumber(length)
      length.dispose()
      return Number.isFinite(count) ? count : 0
    },
    hookHandle(index) {
      return context.getProp(hooksHandle, index)
    },
    logCount: () => logs,
    suppressedLines: () => suppressed,
    dispose() {
      for (const handle of tracked) {
        if (handle.alive) handle.dispose()
      }
      tracked.length = 0
    },
  }

  function evaluate(source: string, filename: string): void {
    const result = context.evalCode(source, filename)
    if (result.error) {
      const dumped = context.dump(result.error) as { message?: unknown } | undefined
      result.error.dispose()
      // A namespace that did not load is not a run. `sandbox-unavailable` is the honest code: the app
      // could not provide the interpreter, rather than the template having done something wrong.
      throw new TemplaterBootstrapError('sandbox-unavailable', `${filename}:${typeof dumped?.message === 'string' ? dumped.message : 'eval'}`)
    }
    result.value.dispose()
  }

  function selectLocale(name: string): void {
    const momentHandle = context.getProp(context.global, 'moment')
    // `moment('en')` parses a date; `moment.locale('en')` changes the locale. Calling the factory with
    // the name would silently succeed and leave every month name in the language the locale file last
    // registered, which is exactly the failure that makes a template's dates look wrong in only one
    // language and reads as a moment bug rather than a wiring one.
    const localeHandle = context.getProp(momentHandle, 'locale')
    const argument = context.newString(name)
    const thisArg = context.undefined
    const result = context.callFunction(localeHandle, thisArg, [argument])
    localeHandle.dispose()
    momentHandle.dispose()
    thisArg.dispose()
    if (result.error) {
      result.error.dispose()
      // English is the fallback moment always carries. A locale file that would not register is a
      // packaging failure, and saying so out loud keeps it from reading as a template bug later.
      options.log('error', 'templater locale could not be set: ' + name)
    } else {
      result.value.dispose()
    }
  }

  function buildConsole(): QuickJSHandle {
    const handle = context.newObject()
    for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
      const fn = context.newFunction(level, (...args) => {
        const text = args.map((one) => describe(context.dump(one))).join(' ').slice(0, MAX_LOG_CHARS)
        // The budget is per run and hard: past it the lines stop. `suppressed` is what lets the run say
        // how much it did not print, instead of leaving the reader with a log that looks complete.
        if (logs < MAX_LOG_LINES) {
          logs += 1
          options.log(level, text)
        } else {
          suppressed += 1
        }
      })
      context.setProp(handle, level, fn)
      fn.dispose()
    }
    return handle
  }
}

/** The name of the run mode, as the number upstream's `RunMode` enum used, in the same order. */
const RUN_MODE_NUMBERS: Record<string, number> = {
  'create-new': 0,
  'append-active': 1,
  'overwrite-file': 2,
  'overwrite-active': 3,
  'dynamic-processor': 4,
  startup: 5,
}

export function runModeNumber(mode: string): number {
  return RUN_MODE_NUMBERS[mode] ?? 0
}

/**
 * A note record, with the path the interpreter's file classes are built on.
 *
 * `RunNoteRef` deliberately carries no path: it is a database row plus a body, and the path a template sees
 * is a property of the folder it sits in, which the run's `index` already resolves. Reading it back from
 * there keeps one answer instead of two, and the fallback (`title.md`) covers the note being created — where
 * the row exists before any folder path was written for it. A template that renames or moves a note is
 * answered by the host, which owns the path from then on.
 */
function withPath(ref: { id: string; title: string } | null, index: TemplateRunContext['index']): Record<string, unknown> | null {
  if (!ref) return null
  const found = index.find((entry) => entry.id === ref.id)
  return { ...ref, path: found?.path ?? `${ref.title}.md` }
}

/**
 * A library template as the virtual file the port's D4 describes.
 *
 * Upstream addresses templates as files — `tp.config.template_file`, `include`, `find_tfile` by name — and
 * Inkstone keeps them as rows. The path is not invented here: it is read back from the run's own index,
 * which `context/file-wrapper.ts` already projected as `Templates/<name>.md`. Asking the index the same way
 * `withPath` does for a note is what keeps one row answering one path to `tp.config.template_file`, to
 * `find_tfile` and to `include` — three readers that would otherwise disagree, and a template that is
 * addressed by a path `note.read` cannot find is a template that cannot be included.
 *
 * `name`, `basename` and `extension` are left out because `TFile` derives all three from the path, and a
 * second spelling of the same split is a second thing to keep in step.
 */
function virtualTemplate(
  template: { id: string; name: string; content: string } | null,
  index: TemplateRunContext['index'],
): Record<string, unknown> | null {
  if (!template) return null
  const found = index.find((entry) => entry.id === template.id)
  return {
    id: template.id,
    title: found?.title ?? template.name,
    path: found?.path ?? `${template.name}.md`,
    content: template.content,
    createdAt: found?.createdAt ?? 0,
    updatedAt: found?.updatedAt ?? 0,
  }
}

/** A logged value, said the way a console would say it: strings as typed, anything else as JSON. */
function describe(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'function') return '[function]'
  try {
    return JSON.stringify(value) ?? 'null'
  } catch {
    // A circular value (which a VM object can be) has no JSON form, and the log line still has to say
    // something about what the template passed in.
    return String(value)
  }
}

function unwrapEvaluated(context: QuickJSContext, result: ReturnType<QuickJSContext['evalCode']>): QuickJSHandle {
  if (result.error) {
    // The interpreter's own words go with the code, the same way `evaluate` above hands them over: a run that
    // never started because the prelude did not evaluate is the one failure a reader cannot debug from
    // `sandbox-unavailable` alone, and the prelude is where a mistake in this file lands.
    const dumped = context.dump(result.error) as { message?: unknown } | undefined
    result.error.dispose()
    throw new TemplaterBootstrapError('sandbox-unavailable', typeof dumped?.message === 'string' ? dumped.message : 'bootstrap')
  }
  return result.value
}

/**
 * A namespace that could not be built.
 *
 * Kept apart from a template failure on purpose: this is the app failing to provide the interpreter, and
 * the code it carries (`sandbox-unavailable`) is the one the reader should see for it.
 */
export class TemplaterBootstrapError extends Error {
  readonly code: string
  readonly detail: string

  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`)
    this.name = 'TemplaterBootstrapError'
    this.code = code
    this.detail = detail
  }
}
