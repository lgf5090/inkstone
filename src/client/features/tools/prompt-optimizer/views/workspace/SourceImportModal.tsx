/**
 * Prompt source menu: paste from the clipboard, import a share code or a local txt/md/json file,
 * and export the current prompt as a share code.
 */
import { useRef, useState } from 'react'
import { ClipboardPaste, FileUp } from 'lucide-react'
import { Button } from '../../../../../components/primitives'
import { Field, Textarea } from '../../../../../components/form'
import { Modal } from '../../../../../components/overlay'
import { t } from '../../../../../lib/i18n'
import { copyText } from '../../../../../lib/clipboard'
import { useUiStore } from '../../../../../lib/ui-store'
import { decodePromptShare, encodePromptShare, type PromptSharePayload } from '@shared/tools/prompt-optimizer/prompt-share-code'

export function SourceImportModal({ open, onClose, title, content, description, onApply, sharePayload, onApplyPayload }: {
  open: boolean
  onClose: () => void
  title: string
  content: string
  description?: string
  onApply: (text: string) => void | Promise<void>
  sharePayload?: Omit<PromptSharePayload, 'content'>
  onApplyPayload?: (payload: PromptSharePayload) => void | Promise<void>
}) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const toast = useUiStore.getState().toast
  let exportCode = ''
  let exportTooLarge = false
  if (content.trim()) {
    try {
      exportCode = encodePromptShare({ ...(sharePayload ?? { kind: 'prompt', title }), content, ...(description ? { description } : {}) })
    } catch {
      exportTooLarge = true
    }
  }
  const finishApply = () => {
    toast(t('tools.prompt_optimizer.share.imported'), 'success')
    onClose()
  }
  const applyText = async (text: string) => {
    if (!text.trim()) return
    await onApply(text)
    finishApply()
  }
  const applyPayload = async (payload: PromptSharePayload) => {
    if (onApplyPayload) await onApplyPayload(payload)
    else await onApply(payload.content)
    finishApply()
  }
  const importCode = async () => {
    let payload: PromptSharePayload
    try {
      payload = decodePromptShare(code)
    } catch (caught) {
      const reason = caught instanceof Error ? caught.message : 'share_code_invalid'
      setError(t(`tools.prompt_optimizer.share.${reason === 'share_code_too_large' ? 'too_large' : 'invalid'}`))
      return
    }
    try {
      setError('')
      await applyPayload(payload)
      setCode('')
    } catch {
      setError(t('tools.prompt_optimizer.share.invalid'))
    }
  }

  const pasteClipboard = async () => {
    try {
      if (!navigator.clipboard?.readText) {
        setError(t('tools.prompt_optimizer.share.clipboard_denied'))
        return
      }
      const text = await navigator.clipboard.readText()
      if (!text.trim()) {
        setError(t('tools.prompt_optimizer.share.clipboard_empty'))
        return
      }
      if (text.trim().startsWith('po1.')) {
        let payload: PromptSharePayload
        try {
          payload = decodePromptShare(text)
        } catch {
          setError(t('tools.prompt_optimizer.share.invalid'))
          return
        }
        await applyPayload(payload)
        return
      }
      await applyText(text)
    } catch {
      setError(t('tools.prompt_optimizer.share.clipboard_denied'))
    }
  }
  const importFile = async (file: File) => {
    if (file.size > 1024 * 1024) {
      setError(t('tools.prompt_optimizer.share.too_large'))
      return
    }
    const name = file.name.toLowerCase()
    if (!/\.(txt|md|markdown|json)$/.test(name)) {
      setError(t('tools.prompt_optimizer.share.unsupported_file'))
      return
    }
    let text: string
    try {
      text = await file.text()
    } catch {
      setError(t('tools.prompt_optimizer.share.invalid'))
      return
    }
    if (name.endsWith('.json')) {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>
        if (typeof parsed.content === 'string') {
          await applyText(parsed.content)
          return
        }
      } catch {
        if (!text.trim().startsWith('po1.')) {
          await applyText(text)
          return
        }
      }
    }
    if (text.trim().startsWith('po1.')) {
      try {
        await applyPayload(decodePromptShare(text))
      } catch {
        setError(t('tools.prompt_optimizer.share.invalid'))
      }
      return
    }
    await applyText(text)
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.prompt_optimizer.share.title')}
      width={680}
      footer={<Button onClick={onClose}>{t('tools.prompt_optimizer.common.close')}</Button>}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => void pasteClipboard()}>
            <ClipboardPaste size={13} />
            {t('tools.prompt_optimizer.share.paste_clipboard')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
            <FileUp size={13} />
            {t('tools.prompt_optimizer.share.import_file')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,.markdown,.json"
            className="hidden"
            aria-label={t('tools.prompt_optimizer.share.import_file')}
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void importFile(file).catch(() => setError(t('tools.prompt_optimizer.share.invalid')))
              event.target.value = ''
            }}
          />
        </div>
        <Field label={t('tools.prompt_optimizer.share.import_code')}>
          <div className="flex items-end gap-2">
            <Textarea
              value={code}
              rows={3}
              onChange={(event) => setCode(event.target.value)}
              placeholder={t('tools.prompt_optimizer.share.import_placeholder')}
              className="min-w-0 flex-1 font-mono text-[length:var(--text-11)]"
            />
            <Button variant="primary" size="sm" disabled={!code.trim()} onClick={() => void importCode()}>
              {t('tools.prompt_optimizer.share.import')}
            </Button>
          </div>
        </Field>
        {exportTooLarge && <p role="alert" className="text-[length:var(--text-12)] text-[var(--text-danger)]">{t('tools.prompt_optimizer.share.too_large')}</p>}
        {exportCode && (
          <Field label={t('tools.prompt_optimizer.share.export_code')} hint={t('tools.prompt_optimizer.share.export_hint')}>
            <div className="flex items-end gap-2">
              <Textarea readOnly value={exportCode} rows={3} className="min-w-0 flex-1 font-mono text-[length:var(--text-11)]" />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyText(exportCode).then((ok) => toast(ok ? t('tools.prompt_optimizer.share.copied') : t('tools.prompt_optimizer.share.copy_failed'), ok ? 'success' : 'error'))}
              >
                {t('tools.prompt_optimizer.workspace.copy')}
              </Button>
            </div>
          </Field>
        )}
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--text-danger)]">{error}</p>}
      </div>
    </Modal>
  )
}