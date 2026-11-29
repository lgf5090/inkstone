import { useEffect, useRef, useState, type DragEvent, type ReactElement } from 'react'
import { Copy, ExternalLink, Upload } from 'lucide-react'
import { Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { copyText } from '../../../lib/clipboard'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedApi, imgbedRedeemGuestClaim, imgbedUpload, type ImgbedGuestClaimSession } from '../api'
import { applyUploadWatermark } from '../upload/watermark'
import type { ImgbedWatermarkSettings } from '@shared/imgbed/settings'

interface GuestUploadConfig {
  enabled: boolean
  folder: string
  maxFileSizeMB: number
  chunkThresholdMB: number
  allowedFileTypes: string[]
  watermark: ImgbedWatermarkSettings
  channel: string
  nameType: string
  guestClaim?: Omit<ImgbedGuestClaimSession, 'sessionExpiresAt'> | null
  claimInvalid?: boolean
}

export function GuestUploadPage(): ReactElement {
  const [config, setConfig] = useState<GuestUploadConfig | null>(null)
  const [claim, setClaim] = useState<ImgbedGuestClaimSession | null>(null)
  const [claimInvalid, setClaimInvalid] = useState(false)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<{ url: string; id?: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const toast = useUi((state) => state.toast)

  useEffect(() => {
    let active = true
    const code = new URLSearchParams(location.search).get('claim')
    imgbedApi<GuestUploadConfig>('/api/imgbed/public/upload-config')
      .then(async (loaded) => {
        if (!active) return
        setConfig(loaded)
        if (loaded.claimInvalid) {
          setClaimInvalid(true)
          setError(t('imgbed.guest.claim_invalid'))
          return
        }
        if (loaded.guestClaim) setClaim({ ...loaded.guestClaim, sessionExpiresAt: loaded.guestClaim.expiresAt })
        if (!code) return
        try {
          const redeemed = await imgbedRedeemGuestClaim(code)
          if (!active) return
          setClaim(redeemed)
          const cleanUrl = new URL(location.href)
          cleanUrl.searchParams.delete('claim')
          history.replaceState({}, '', cleanUrl)
        } catch (reason) {
          if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
        }
      })
      .catch((reason: Error) => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [])

  const uploadConfig = config && claim ? { ...config, enabled: true, folder: claim.folder } : config

  const upload = async (file: File): Promise<void> => {
    if (!uploadConfig || busy) return
    setBusy(true)
    setProgress(0)
    setError('')
    setResult(null)
    try {
      if (file.size > uploadConfig.maxFileSizeMB * 1024 * 1024) throw new Error(t('imgbed.error.file_too_large'))
      const prepared = await applyUploadWatermark(file, uploadConfig.watermark)
      const controller = new AbortController()
      const first = (await imgbedUpload(prepared, uploadConfig.folder.replace(/^\/+/, ''), uploadConfig.nameType, uploadConfig.channel, '', setProgress, controller.signal, uploadConfig.chunkThresholdMB))[0]
      if (!first?.url) throw new Error(t('imgbed.upload.failed'))
      setResult({ url: first.url, id: first.id })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.upload.failed'))
    } finally {
      setBusy(false)
    }
  }

  const onDrop = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (file) void upload(file)
  }

  const copy = async (): Promise<void> => {
    if (!result) return
    const ok = await copyText(result.url.startsWith('http') ? result.url : `${location.origin}${result.url}`)
    toast({ title: t(ok ? 'imgbed.upload.copied' : 'imgbed.common.error'), tone: ok ? 'success' : 'danger' })
  }

  if (!config && !error) return <div className="flex h-full items-center justify-center"><LoadingBlock label={t('imgbed.common.loading')} /></div>
  if (error && !config) return <div className="flex h-full items-center justify-center p-6"><Empty art="search" title={error} action={<Button onClick={() => location.reload()}>{t('imgbed.common.retry')}</Button>} /></div>
  if (claimInvalid || (!claim && new URLSearchParams(location.search).has('claim'))) return <div className="flex h-full items-center justify-center p-6"><Empty art="search" title={error || t('imgbed.common.loading')} action={<Button onClick={() => location.reload()}>{t('imgbed.common.retry')}</Button>} /></div>
  if (!uploadConfig?.enabled) return <div className="flex h-full items-center justify-center p-6"><Empty art="search" title={t('imgbed.guest.disabled')} /></div>

  const accept = uploadConfig.allowedFileTypes.map((extension) => `.${extension}`).join(',')
  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center gap-4 p-4 md:p-8">
      <header className="space-y-1 text-center">
        <h1 className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{t('imgbed.guest.title')}</h1>
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('imgbed.guest.hint')}</p>
        {claim ? <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.guest.claim_context', { folder: claim.folder, expires: new Date(claim.expiresAt).toLocaleString() })}</p> : null}
      </header>
      <section
        onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex min-h-56 flex-col items-center justify-center gap-3 rounded-[var(--r-lg)] border border-dashed p-6 text-center ${dragging ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-default)] bg-[var(--bg-surface)]'}`}
      >
        <Upload size={28} className="text-[var(--accent)]" aria-hidden="true" />
        <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{t('imgbed.guest.drop')}</p>
        <input ref={inputRef} type="file" accept={accept} className="hidden" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = '' }} />
        <Button variant="primary" icon={<Upload size={14} />} loading={busy} onClick={() => inputRef.current?.click()}>{t('imgbed.guest.choose')}</Button>
        {busy ? <div className="w-full max-w-sm space-y-1" role="status" aria-live="polite"><div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-valuetext={`${progress}%`} className="h-2 overflow-hidden rounded-[var(--r-sm)] bg-[var(--bg-sunken)]"><div className="h-full bg-[var(--accent)]" style={{ width: `${progress}%` }} /></div><span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{progress}%</span></div> : null}
      </section>
      {error ? <p role="alert" className="text-center text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
      {result ? (
        <section className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3" aria-live="polite">
          <p className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.guest.success')}</p>
          <div className="flex items-center gap-2">
            <Input readOnly value={result.url.startsWith('http') ? result.url : `${location.origin}${result.url}`} aria-label={t('imgbed.guest.link')} className="min-w-0 flex-1" onFocus={(event) => event.currentTarget.select()} />
            <IconButton label={t('imgbed.upload.copy')} onClick={() => void copy()}><Copy size={14} /></IconButton>
            <a href={result.url} target="_blank" rel="noreferrer" aria-label={t('imgbed.library.open_new_tab')} className="inline-flex size-9 items-center justify-center rounded-[var(--r-md)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"><ExternalLink size={14} /></a>
          </div>
        </section>
      ) : null}
    </div>
  )
}
