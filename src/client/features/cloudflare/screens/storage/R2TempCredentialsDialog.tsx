/**
 * R2 temporary S3 credentials scoped to one bucket.
 *
 * A parent R2 access key is required: temporary credentials can never exceed that key's permissions.
 * The secret is shown once, with copy controls, and is never written to the audit log.
 */
import { useState } from 'react'
import { Field, Input, Textarea } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { storageApi, type R2TempCredential } from '../../api/storage'
import { useCfT } from '../../i18n'
import { CopyButton } from '../../components/CopyButton'

const PERMISSIONS = ['object-read-only', 'object-read-write', 'admin-read-only', 'admin-read-write'] as const

export function R2TempCredentialsDialog({
  accountId,
  bucket,
  readOnly,
  onClose,
}: {
  accountId: string
  bucket: string
  readOnly: boolean
  onClose: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [parentAccessKeyId, setParentAccessKeyId] = useState('')
  const [permission, setPermission] = useState<string>('object-read-only')
  const [ttl, setTtl] = useState('3600')
  const [prefixes, setPrefixes] = useState('')
  const [objects, setObjects] = useState('')
  const [credential, setCredential] = useState<R2TempCredential | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function create(): Promise<void> {
    if (busy || !parentAccessKeyId.trim()) return
    setBusy(true)
    setError('')
    try {
      const result = await storageApi.createR2TempCredential(accountId, bucket, {
        parentAccessKeyId: parentAccessKeyId.trim(),
        permission,
        ttlSeconds: Number(ttl) || 3600,
        ...(prefixes.trim() ? { prefixes: prefixes.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) } : {}),
        ...(objects.trim() ? { objects: objects.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) } : {}),
      })
      setCredential(result)
      toast({ title: t('cloudflare.storage.r2_temp_created'), tone: 'success' })
    } catch (reason) {
      setError(cfErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('cloudflare.storage.r2_temp_title', { bucket })}
      width={640}
      dismissible={!busy}
      footer={<Button variant="secondary" onClick={onClose}>{uiT('common.close')}</Button>}
    >
      <div className="space-y-3">
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.storage.r2_temp_hint')}</p>
        {credential ? (
          <div className="space-y-3">
            <p className="text-[length:var(--text-12)] text-[var(--warning)]">{t('cloudflare.storage.r2_temp_once')}</p>
            <Field label={t('cloudflare.storage.r2_temp_access_key')}>
              <div className="flex items-center gap-1">
                <Input readOnly value={credential.accessKeyId} className="font-mono text-[length:var(--text-11)]" />
                <CopyButton text={credential.accessKeyId} size="sm" />
              </div>
            </Field>
            <Field label={t('cloudflare.storage.r2_temp_secret_key')}>
              <div className="flex items-center gap-1">
                <Input readOnly value={credential.secretAccessKey} className="font-mono text-[length:var(--text-11)]" />
                <CopyButton text={credential.secretAccessKey} size="sm" />
              </div>
            </Field>
            <Field label={t('cloudflare.storage.r2_temp_session_token')}>
              <div className="flex items-center gap-1">
                <Input readOnly value={credential.sessionToken} className="font-mono text-[length:var(--text-11)]" />
                <CopyButton text={credential.sessionToken} size="sm" />
              </div>
            </Field>
          </div>
        ) : (
          <>
            <Field label={t('cloudflare.storage.r2_temp_parent')} required>
              <Input value={parentAccessKeyId} onChange={(event) => setParentAccessKeyId(event.target.value)} className="font-mono" disabled={readOnly} />
            </Field>
            <Field label={t('cloudflare.storage.r2_temp_permission')}>
              <SelectMenu
                label={t('cloudflare.storage.r2_temp_permission')}
                value={permission}
                options={PERMISSIONS.map((value) => ({ value, label: value }))}
                onChange={setPermission}
                disabled={readOnly}
              />
            </Field>
            <Field label={t('cloudflare.storage.r2_temp_ttl')} hint={t('cloudflare.storage.r2_temp_ttl_hint')}>
              <Input type="number" min={60} max={604800} value={ttl} onChange={(event) => setTtl(event.target.value)} disabled={readOnly} />
            </Field>
            <Field label={t('cloudflare.storage.r2_temp_prefixes')} hint={t('cloudflare.storage.r2_temp_scope_hint')}>
              <Textarea value={prefixes} rows={3} onChange={(event) => setPrefixes(event.target.value)} disabled={readOnly} />
            </Field>
            <Field label={t('cloudflare.storage.r2_temp_objects')}>
              <Textarea value={objects} rows={3} onChange={(event) => setObjects(event.target.value)} disabled={readOnly} />
            </Field>
            {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
            <div className="flex justify-end">
              <Button variant="primary" loading={busy} disabled={readOnly || !parentAccessKeyId.trim()} onClick={() => void create()}>
                {t('cloudflare.storage.r2_temp_create')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
