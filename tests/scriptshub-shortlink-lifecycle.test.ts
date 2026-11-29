// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { TOOLS_SHORTLINKS_SCHEMA_STATEMENTS } from '../src/worker/tools/shortlinks/schema'
import { ShortlinksStore } from '../src/worker/tools/shortlinks'
import { disableScriptsHubShortlink, enableScriptsHubShortlink, updateScriptsHubShortlink } from '../src/worker/scriptshub/publication-links'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = 'user-a'
let sqlite: DatabaseSync

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(TOOLS_SHORTLINKS_SCHEMA_STATEMENTS.join(';'))
})

describe('ScriptsHub short-link lifecycle', () => {
  it('updates the target when a publication path changes and disables it when the publication goes away', async () => {
    const store = new ShortlinksStore(makeD1(sqlite), USER)
    const created = await store.createLink({
      url: 'https://inkstone.test/sc/old/path.sh',
      label: 'old/path.sh',
      custom_slug: 'scriptshub-lifecycle',
      created_via: 'scriptshub',
    })
    const slug = created.slugs[0]!.slug
    const env = testBindings(makeD1(sqlite))

    await updateScriptsHubShortlink(env, USER, slug, 'https://inkstone.test', 'new/path.sh')
    const moved = await store.getLinkById(created.id)
    expect(moved?.url).toBe('https://inkstone.test/sc/new/path.sh')
    expect(moved?.label).toBe('new/path.sh')

    await disableScriptsHubShortlink(env, USER, slug)
    const disabled = await store.getLinkById(created.id)
    expect(disabled?.lifecycle_state).toBe('disabled')

    await enableScriptsHubShortlink(env, USER, slug)
    const restored = await store.getLinkById(created.id)
    expect(restored?.lifecycle_state).toBe('active')
    expect(restored?.slugs.every((entry) => entry.disabled_at === null)).toBe(true)
  })
})
