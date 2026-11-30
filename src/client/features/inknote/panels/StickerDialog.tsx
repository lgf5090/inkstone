import { useState } from 'react'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'
import { inknoteApi } from '../api'
import { useInknoteStore } from '../store'

const STICKERS = ['⭐', '❤️', '👍', '🎉', '🌈', '🔥', '✅', '❌', '💡', '📌', '🌟', '🍀', '🎈', '💬', '📚', '✏️'] as const

async function stickerBlob(emoji: string): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('inknote.sticker.failed'))
  context.font = '160px system-ui'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(emoji, 128, 140)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error(t('inknote.sticker.failed'))
  return blob
}

interface StickerDialogProps {
  open: boolean
  onClose: () => void
  noteId: string
  pageId: string
  layerId?: string | null
}

export function StickerDialog({ open, onClose, noteId, pageId, layerId }: StickerDialogProps) {
  const insertImageAsset = useInknoteStore((state) => state.insertImageAsset)
  const toast = useUi((state) => state.toast)
  const [busy, setBusy] = useState(false)

  const insert = async (emoji: string) => {
    setBusy(true)
    try {
      const blob = await stickerBlob(emoji)
      const asset = await inknoteApi.uploadAsset(new File([blob], 'sticker.png', { type: 'image/png' }), 'image', noteId)
      if (!await insertImageAsset(noteId, pageId, asset, layerId, emoji)) {
        toast({ title: t('inknote.save_failed'), tone: 'danger' })
        return
      }
      toast({ title: t('inknote.sticker.inserted') })
      onClose()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t('inknote.sticker.title')} width={520}>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
        {STICKERS.map((emoji) => (
          <button key={emoji} type="button" aria-label={emoji} disabled={busy} onClick={() => void insert(emoji)} className="flex aspect-square items-center justify-center rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-3xl hover:bg-[var(--bg-hover)] disabled:opacity-50">
            {emoji}
          </button>
        ))}
      </div>
    </Modal>
  )
}
