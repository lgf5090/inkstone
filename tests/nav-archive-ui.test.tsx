// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NavLink } from '../src/shared/nav/model'
import { NavArchiveModal } from '../src/client/features/nav/NavArchiveModal'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const link: NavLink = { id: 'a'.repeat(26), title: 'Article', url: 'https://example.com/', icon: null, description: null, categoryId: 'b'.repeat(26), tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1, updatedAt: 1 }
let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.restoreAllMocks()
  useSession.setState({ user: { id: 'user-1' } as never })
  useNavStore.setState({ unlocks: {} })
})
afterEach(() => { rendered?.unmount(); rendered = null; vi.restoreAllMocks() })

describe('navigation archive reader', () => {
  it('renders saved text and highlights without executing page markup', async () => {
    vi.spyOn(navApi, 'readArchive').mockResolvedValue({
      archive: {
        linkId: link.id,
        title: 'Saved article',
        text: 'Readable body <script>alert(1)</script>',
        createdAt: 1,
        highlights: [{ id: 'c'.repeat(26), linkId: link.id, quote: 'Readable body', note: 'Remember this', createdAt: 1 }],
      },
    })
    rendered = renderElement(<NavArchiveModal link={link} onClose={() => {}} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.body.textContent).toContain('Readable body <script>alert(1)</script>')
    expect(document.querySelector('script')).toBeNull()
    expect(document.body.textContent).toContain('Remember this')
    expect(document.body.textContent).toContain(t('nav.archive.highlights'))
  })
})
