import type { ReferenceDocEntry, ReferenceModuleDoc } from './registry'
import { REFERENCE_ENTRIES_1 } from './docs-entries-1'
import { REFERENCE_ENTRIES_2 } from './docs-entries-2'

/**
 * The twelve modules the engine publishes, in the order the panel lists them.
 *
 * `dynamic` is the honest flag: four of these have member sets that are decided by the reader's own notes
 * (`tp.user`, `tp.frontmatter`) or are façades whose unknown members answer a throwing placeholder rather
 * than `undefined` (`tp.app`, `tp.obsidian`). A list under one of those is a sample, not a boundary, and
 * the panel has to be able to say so.
 */
export const REFERENCE_MODULES: readonly ReferenceModuleDoc[] = [
  {
    module: 'file',
    descriptionKey: 'templater.ref.file.module',
    dynamic: false,
  },
  {
    module: 'date',
    descriptionKey: 'templater.ref.date.module',
    dynamic: false,
  },
  {
    module: 'moment',
    descriptionKey: 'templater.ref.moment.module',
    dynamic: false,
  },
  {
    module: 'system',
    descriptionKey: 'templater.ref.system.module',
    dynamic: false,
  },
  {
    module: 'web',
    descriptionKey: 'templater.ref.web.module',
    dynamic: false,
  },
  {
    module: 'frontmatter',
    descriptionKey: 'templater.ref.frontmatter.module',
    dynamic: true,
  },
  {
    module: 'config',
    descriptionKey: 'templater.ref.config.module',
    dynamic: false,
  },
  {
    module: 'hooks',
    descriptionKey: 'templater.ref.hooks.module',
    dynamic: false,
  },
  {
    module: 'user',
    descriptionKey: 'templater.ref.user.module',
    dynamic: true,
  },
  {
    module: 'base',
    descriptionKey: 'templater.ref.base.module',
    dynamic: false,
  },
  {
    module: 'obsidian',
    descriptionKey: 'templater.ref.obsidian.module',
    dynamic: true,
  },
  {
    module: 'app',
    descriptionKey: 'templater.ref.app.module',
    dynamic: true,
  },
]

export const REFERENCE_ENTRIES: readonly ReferenceDocEntry[] = [...REFERENCE_ENTRIES_1, ...REFERENCE_ENTRIES_2]
