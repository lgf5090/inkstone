import { describe, expect, it } from 'vitest'
import { pagesEnvDeletePatch } from '../src/client/features/cloudflare/screens/workers/PagesSettingsDrawer'

describe('Pages environment deletion', () => {
  it('sends the deleted key as null in both environments and keeps the others', () => {
    const patch = pagesEnvDeletePatch(
      { env_vars: { KEEP: { type: 'plain_text', value: '1' }, DROP: { type: 'plain_text', value: '2' } } },
      { env_vars: { DROP: { type: 'secret_text' }, PREVIEW_ONLY: { type: 'plain_text', value: '3' } } },
      'DROP',
    )

    expect(patch).toEqual({
      production: {
        env_vars: {
          KEEP: { type: 'plain_text', value: '1' },
          DROP: null,
        },
      },
      preview: {
        env_vars: {
          DROP: null,
          PREVIEW_ONLY: { type: 'plain_text', value: '3' },
        },
      },
    })
  })
})
