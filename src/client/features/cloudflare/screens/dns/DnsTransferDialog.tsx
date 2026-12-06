/**
 * Import and export one zone's DNS records as a BIND file.
 *
 * Export is a read: the dialog fetches the text and offers a copy control. Import posts the pasted
 * text to the server, which forwards it as the multipart file Cloudflare expects, so the browser never
 * has to know the upstream request shape.
 */
import { useEffect, useState } from 'react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Switch, Textarea } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { dnsApi, type ZoneHint } from '../../api/dns'
import { useCfT } from '../../i18n'
import { CopyButton } from '../../components/CopyButton'

export function DnsTransferDialog({
  domain,
  hint,
  mode,
  onClose,
  onImported,
}: {
  domain: string
  hint?: ZoneHint
  mode: 'import' | 'export'
  onClose: () => void
  onImported?: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [content, setContent] = useState('')
  const [proxied, setProxied] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (mode !== 'export') return
    let cancelled = false
    setLoading(true)
    setError('')
    dnsApi.exportRecords(domain, hint)
      .then((body) => { if (!cancelled) setContent(body.content) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [domain, hint?.accountId, hint?.zoneId, mode])

  async function submit(): Promise<void> {
    if (busy || !content.trim()) return
    setBusy(true)
    setError('')
    try {
      const result = await dnsApi.importRecords(domain, content, proxied, hint)
      toast({ title: t('cloudflare.dns.import_done', { added: result.added, parsed: result.parsed }), tone: 'success' })
      onImported?.()
      onClose()
    } catch (reason) {
      setError(cfErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  const importing = mode === 'import'

  return (
    <Modal
      open
      onClose={onClose}
      title={importing ? t('cloudflare.dns.import_title') : t('cloudflare.dns.export_title')}
      width={760}
      dismissible={!busy}
      footer={importing ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>{uiT('common.cancel')}</Button>
          <Button loading={busy} disabled={!content.trim()} onClick={() => void submit()}>{t('cloudflare.dns.import_submit')}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <CopyButton text={content} label={uiT('common.copy')} />
          <Button variant="secondary" onClick={onClose}>{uiT('common.close')}</Button>
        </div>
      )}
    >
      <div className="space-y-3">
        {loading ? <LoadingBlock /> : null}
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        {!loading && (
          <Field label={t('cloudflare.dns.bind_file')} hint={importing ? t('cloudflare.dns.import_hint') : t('cloudflare.dns.export_hint')}>
            <Textarea
              value={content}
              rows={14}
              readOnly={!importing}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setContent(event.target.value)}
              placeholder={importing ? t('cloudflare.dns.import_placeholder') : undefined}
            />
          </Field>
        )}
        {importing && (
          <div className="flex items-center gap-2">
            <Switch checked={proxied} onChange={setProxied} label={t('cloudflare.dns.import_proxied')} />
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('cloudflare.dns.import_proxied')}</span>
          </div>
        )}
      </div>
    </Modal>
  )
}
