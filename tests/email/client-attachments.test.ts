// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmailAttachment } from '@shared/email/model'
import { api } from '../../src/client/lib/api'
import { t } from '../../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../../src/client/lib/test-render'
import { AttachmentList } from '../../src/client/features/email/AttachmentList'

function attachment(patch: Partial<EmailAttachment> & { id: string }): EmailAttachment {
  return {
    filename: 'file.bin',
    mime: 'application/octet-stream',
    size: 1024,
    width: null,
    height: null,
    contentId: null,
    disposition: 'attachment',
    url: `/api/email/files/${patch.id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }
}

const attachments = [
  attachment({ id: 'a1', filename: 'photo.png', mime: 'image/png', size: 2048 }),
  attachment({ id: 'a2', filename: 'report.pdf', mime: 'application/pdf', size: 1024 }),
]

let view: RenderedElement | null = null

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((node) => node.textContent?.trim() === label)
  if (!found) throw new Error(`no button named ${label}`)
  return found
}

describe('email attachments', () => {
  it('shows a lazy thumbnail for images and the total size', () => {
    view = renderElement(createElement(AttachmentList, { attachments, label: 'Attachments' }))
    const image = view.container.querySelector<HTMLImageElement>('img')
    expect(image).not.toBeNull()
    expect(image?.getAttribute('src')).toBe('/api/email/files/a1')
    expect(image?.getAttribute('loading')).toBe('lazy')
    expect(view.container.querySelectorAll('img')).toHaveLength(1)
    expect(view.container.textContent).toContain('3.0 KB')
  })

  it('packs every attachment on request', async () => {
    const zip = vi.spyOn(api.email, 'downloadAttachmentsZip').mockResolvedValue(undefined)
    view = renderElement(createElement(AttachmentList, {
      attachments,
      label: 'Attachments',
      accountId: 'acc1',
      messageId: 'm1',
      archiveName: 'Quarterly report',
    }))

    await act(async () => button(t('email.attachments.download_all')).click())

    expect(zip).toHaveBeenCalledWith('acc1', 'm1', 'Quarterly report.zip')
  })

  it('keeps the download and CloudDrive actions behind a message identity', () => {
    view = renderElement(createElement(AttachmentList, { attachments, label: 'Attachments' }))
    expect(() => button(t('email.attachments.download_all'))).toThrow()
    expect(() => button(t('email.attachments.save_clouddrive'))).toThrow()
    view.unmount()

    view = renderElement(createElement(AttachmentList, {
      attachments,
      label: 'Attachments',
      accountId: 'acc1',
      messageId: 'm1',
    }))
    expect(button(t('email.attachments.download_all'))).toBeTruthy()
    expect(button(t('email.attachments.save_clouddrive'))).toBeTruthy()
  })
})
