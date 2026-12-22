import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Button } from '../../../components/primitives'
import { Checkbox, Field, Input, Select, SettingRow, Switch, Textarea } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedApi } from '../api'
import { imgbedChannelLabel } from '@shared/imgbed/model'
import type {
  ImgbedAiSettings,
  ImgbedOthersSettings,
  ImgbedPageSettings,
  ImgbedSecuritySettings,
  ImgbedUploadSettings,
} from '@shared/imgbed/settings'

type Group = 'page' | 'upload' | 'security' | 'others' | 'ai'

function useGroup<T>(group: Group): {
  value: T | null
  setValue: (next: T) => void
  loaded: boolean
  saving: boolean
  save: (next?: T) => Promise<void>
  extra: Record<string, unknown>
  error: string
  retry: () => void
} {
  const [value, setValue] = useState<T | null>(null)
  const [extra, setExtra] = useState<Record<string, unknown>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const toast = useUi((state) => state.toast)
  const load = useCallback((): void => {
    setError('')
    imgbedApi<{ value: T } & Record<string, unknown>>(`/api/imgbed/settings/${group}`)
      .then((result) => { setValue(result.value); setExtra(result as unknown as Record<string, unknown>) })
      .catch((reason: unknown) => {
        const message = reason instanceof Error ? reason.message : t('imgbed.common.error')
        setError(message)
        toast({ title: message, tone: 'danger' })
      })
  }, [group, toast])
  useEffect(() => { load() }, [load])
  const save = async (next?: T): Promise<void> => {
    const payload = next ?? value
    if (!payload) return
    setSaving(true)
    try {
      await imgbedApi(`/api/imgbed/settings/${group}`, { method: 'PUT', body: payload })
      toast({ title: t('imgbed.settings.saved'), tone: 'success' })
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setSaving(false) }
  }
  return { value, setValue, loaded: value !== null, saving, save, extra, error, retry: load }
}

function GroupLoad({ error, retry }: { error: string; retry: () => void }): ReactElement {
  if (error) return <Empty art="search" title={error} action={<Button onClick={retry}>{t('imgbed.common.retry')}</Button>} />
  return <LoadingBlock label={t('imgbed.common.loading')} />
}

function SaveRow({ saving, save }: { saving: boolean; save: () => Promise<void> }): ReactElement {
  return <div className="flex justify-end"><Button loading={saving} onClick={() => void save()}>{t('imgbed.settings.save')}</Button></div>
}

function Panel({ children }: { children: ReactNode }): ReactElement {
  return <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">{children}</div>
}

function SettingsSection({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section aria-label={title} className="space-y-1 border-b border-[var(--border-subtle)] pb-2 last:border-b-0 last:pb-0">
      <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{title}</h3>
      {children}
    </section>
  )
}

export function PageSettingsForm(): ReactElement {
  const { value, setValue, loaded, saving, save, error, retry } = useGroup<ImgbedPageSettings>('page')
  if (!loaded || !value) return <GroupLoad error={error} retry={retry} />
  const set = <K extends keyof ImgbedPageSettings>(key: K, next: ImgbedPageSettings[K]): void => setValue({ ...value, [key]: next })
  return (
    <Panel>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label={t('imgbed.settings.announcement')} className="md:col-span-2"><Textarea value={value.announcement} onChange={(event) => set('announcement', event.target.value)} rows={4} /></Field>
        <Field label={t('imgbed.settings.url_prefix')}><Input value={value.urlPrefix} onChange={(event) => set('urlPrefix', event.target.value)} placeholder="https://cdn.example.com/imgbed/file/" /></Field>
        <Field label={t('imgbed.settings.default_folder')}><Input value={value.defaultFolder} onChange={(event) => set('defaultFolder', event.target.value)} placeholder={t('imgbed.settings.folder_placeholder')} /></Field>
        <Field label={t('imgbed.settings.default_name_type')}>
          <Select value={value.defaultNameType} onChange={(event) => set('defaultNameType', event.target.value as ImgbedPageSettings['defaultNameType'])}>
            <option value="default">{t('imgbed.name.default')}</option>
            <option value="index">{t('imgbed.name.index')}</option>
            <option value="origin">{t('imgbed.name.origin')}</option>
            <option value="short">{t('imgbed.name.short')}</option>
          </Select>
        </Field>
        <Field label={t('imgbed.settings.default_upload_channel')}>
          <Select value={value.defaultUploadChannel} onChange={(event) => set('defaultUploadChannel', event.target.value as ImgbedPageSettings['defaultUploadChannel'])}>
            {['telegram', 'cfr2', 's3', 'discord', 'huggingface', 'webdav'].map((type) => <option key={type} value={type}>{imgbedChannelLabel(type)}</option>)}
          </Select>
        </Field>
        <Field label={t('imgbed.settings.default_channel_name')}><Input value={value.defaultChannelName} onChange={(event) => set('defaultChannelName', event.target.value)} /></Field>
        <Field label={t('imgbed.settings.default_compress')}><div className="flex flex-wrap gap-3"><Checkbox checked={value.defaultCompress} onChange={(next) => set('defaultCompress', next)} label={t('imgbed.upload.compress')} /><Checkbox checked={value.defaultConvertToWebp} onChange={(next) => set('defaultConvertToWebp', next)} label={t('imgbed.settings.default_webp')} /><Checkbox checked={value.showDirectorySuggestions} onChange={(next) => set('showDirectorySuggestions', next)} label={t('imgbed.settings.show_directory')} /></div></Field>
        <Field label={t('imgbed.settings.compress_threshold')}><Input type="number" value={value.defaultCompressBar} onChange={(event) => set('defaultCompressBar', Number(event.target.value))} /></Field>
        <Field label={t('imgbed.settings.compress_quality')}><Input type="number" value={value.defaultCompressQuality} onChange={(event) => set('defaultCompressQuality', Number(event.target.value))} /></Field>
      </div>
      <div className="mt-3"><SaveRow saving={saving} save={save} /></div>
    </Panel>
  )
}

export function UploadSettingsForm(): ReactElement {
  const { value, setValue, loaded, saving, save, error, retry } = useGroup<ImgbedUploadSettings>('upload')
  const [allowedFileTypes, setAllowedFileTypes] = useState('')
  useEffect(() => { if (value) setAllowedFileTypes(value.allowedFileTypes.join(', ')) }, [loaded])
  if (!loaded || !value) return <GroupLoad error={error} retry={retry} />
  const saveUpload = (): Promise<void> => save({
    ...value,
    allowedFileTypes: allowedFileTypes.split(',').map((item) => item.trim().replace(/^\./, '').toLowerCase()).filter(Boolean),
  })
  const setWatermark = <K extends keyof ImgbedUploadSettings['watermark']>(key: K, next: ImgbedUploadSettings['watermark'][K]): void => {
    setValue({ ...value, watermark: { ...value.watermark, [key]: next } })
  }
  const setGuestUpload = <K extends keyof ImgbedUploadSettings['guestUpload']>(key: K, next: ImgbedUploadSettings['guestUpload'][K]): void => {
    setValue({ ...value, guestUpload: { ...value.guestUpload, [key]: next } })
  }
  return (
    <Panel>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label={t('imgbed.settings.max_file_size')} hint={t('imgbed.settings.max_file_hint')}><Input type="number" value={value.maxFileSizeMB} onChange={(event) => setValue({ ...value, maxFileSizeMB: Number(event.target.value) })} /></Field>
        <Field label={t('imgbed.settings.chunk_threshold')}><Input type="number" min={5} max={1024} value={value.chunkThresholdMB} onChange={(event) => setValue({ ...value, chunkThresholdMB: Number(event.target.value) })} /></Field>
        <Field label={t('imgbed.settings.part_size')} hint={t('imgbed.settings.part_size_hint')}><Input type="number" min={5} max={64} value={value.partSizeMB} onChange={(event) => setValue({ ...value, partSizeMB: Number(event.target.value) })} /></Field>
        <Field label={t('imgbed.settings.allowed_file_types')} hint={t('imgbed.settings.allowed_file_types_hint')} className="md:col-span-2"><Input value={allowedFileTypes} onChange={(event) => setAllowedFileTypes(event.target.value)} placeholder={t('imgbed.settings.allowed_file_types_placeholder')} /></Field>
        <Field label={t('imgbed.settings.strip_metadata')} hint={t('imgbed.settings.strip_metadata_hint')}><Switch checked={value.stripMetadata} onChange={(next) => setValue({ ...value, stripMetadata: next })} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.watermark')} hint={t('imgbed.settings.watermark_hint')}><Switch checked={value.watermark.enabled} onChange={(next) => setWatermark('enabled', next)} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.watermark_text')} className="md:col-span-2"><Input maxLength={80} value={value.watermark.text} onChange={(event) => setWatermark('text', event.target.value)} placeholder={t('imgbed.settings.watermark_text_placeholder')} /></Field>
        <Field label={t('imgbed.settings.watermark_position')}>
          <Select value={value.watermark.position} onChange={(event) => setWatermark('position', event.target.value as ImgbedUploadSettings['watermark']['position'])}>
            {([
              ['top-left', 'imgbed.settings.watermark_position_top_left'],
              ['top-right', 'imgbed.settings.watermark_position_top_right'],
              ['bottom-left', 'imgbed.settings.watermark_position_bottom_left'],
              ['bottom-right', 'imgbed.settings.watermark_position_bottom_right'],
              ['center', 'imgbed.settings.watermark_position_center'],
            ] as const).map(([position, label]) => <option key={position} value={position}>{t(label)}</option>)}
          </Select>
        </Field>
        <Field label={t('imgbed.settings.watermark_opacity')}><Input type="number" min={0.1} max={1} step={0.1} value={value.watermark.opacity} onChange={(event) => setWatermark('opacity', Number(event.target.value))} /></Field>
        <Field label={t('imgbed.settings.watermark_size')}><Input type="number" min={12} max={96} value={value.watermark.size} onChange={(event) => setWatermark('size', Number(event.target.value))} /></Field>
        <Field label={t('imgbed.settings.guest_upload')} hint={t('imgbed.settings.guest_upload_hint')}><Switch checked={value.guestUpload.enabled} onChange={(next) => setGuestUpload('enabled', next)} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.guest_upload_folder')}><Input value={value.guestUpload.folder} onChange={(event) => setGuestUpload('folder', event.target.value)} placeholder={t('imgbed.settings.folder_placeholder')} /></Field>
        <Field label={t('imgbed.settings.load_balance')} className="md:col-span-2">
          <div className="flex flex-wrap gap-3">
            {(['telegram', 'cfr2', 's3', 'discord', 'huggingface', 'webdav'] as const).map((type) => (
              <Checkbox key={type} checked={value.loadBalance[type]} onChange={(next) => setValue({ ...value, loadBalance: { ...value.loadBalance, [type]: next } })} label={imgbedChannelLabel(type)} />
            ))}
          </div>
        </Field>
      </div>
      <div className="mt-3"><SaveRow saving={saving} save={saveUpload} /></div>
    </Panel>
  )
}

export function OthersSettingsForm(): ReactElement {
  const { value, setValue, loaded, saving, save, error, retry } = useGroup<ImgbedOthersSettings>('others')
  const [password, setPassword] = useState('')
  const [clearPassword, setClearPassword] = useState(false)
  if (!loaded || !value) return <GroupLoad error={error} retry={retry} />
  const hasPassword = Boolean((value.webDAV as unknown as { hasPassword?: boolean }).hasPassword)
  return (
    <Panel>
      <div className="space-y-3">
        <SettingsSection title={t('imgbed.settings.public_browse')}>
          <SettingRow title={t('imgbed.settings.enabled')}>
            <Switch checked={value.publicBrowse.enabled} onChange={(next) => setValue({ ...value, publicBrowse: { ...value.publicBrowse, enabled: next } })} label={t('imgbed.settings.enabled')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.allowed_dir')}>
            <Input value={value.publicBrowse.allowedDir} onChange={(event) => setValue({ ...value, publicBrowse: { ...value.publicBrowse, allowedDir: event.target.value } })} placeholder={t('imgbed.settings.allowed_dir')} aria-label={t('imgbed.settings.allowed_dir')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.show_original_names')} description={t('imgbed.settings.show_original_names_hint')}>
            <Switch checked={value.publicBrowse.showOriginalNames} onChange={(next) => setValue({ ...value, publicBrowse: { ...value.publicBrowse, showOriginalNames: next } })} label={t('imgbed.settings.show_original_names')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.show_public_tags')} description={t('imgbed.settings.show_public_tags_hint')}>
            <Switch checked={value.publicBrowse.showTags} onChange={(next) => setValue({ ...value, publicBrowse: { ...value.publicBrowse, showTags: next } })} label={t('imgbed.settings.show_public_tags')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.auto_publish')} description={t('imgbed.settings.auto_publish_hint')}>
            <Switch checked={value.publicBrowse.autoPublish} onChange={(next) => setValue({ ...value, publicBrowse: { ...value.publicBrowse, autoPublish: next } })} label={t('imgbed.settings.auto_publish')} />
          </SettingRow>
        </SettingsSection>
        <SettingsSection title={t('imgbed.settings.random_api')}>
          <SettingRow title={t('imgbed.settings.enabled')}>
            <Switch checked={value.randomImageAPI.enabled} onChange={(next) => setValue({ ...value, randomImageAPI: { ...value.randomImageAPI, enabled: next } })} label={t('imgbed.settings.enabled')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.allowed_dir')}>
            <Input value={value.randomImageAPI.allowedDir} onChange={(event) => setValue({ ...value, randomImageAPI: { ...value.randomImageAPI, allowedDir: event.target.value } })} placeholder={t('imgbed.settings.allowed_dir')} aria-label={t('imgbed.settings.allowed_dir')} />
          </SettingRow>
        </SettingsSection>
        <SettingsSection title={t('imgbed.settings.trash_retention')}>
          <SettingRow title={t('imgbed.settings.trash_retention')} description={t('imgbed.settings.trash_retention_hint')}>
            <Input type="number" min={1} max={3650} value={value.trash.retentionDays} onChange={(event) => setValue({ ...value, trash: { retentionDays: Number(event.target.value) } })} aria-label={t('imgbed.settings.trash_retention')} />
          </SettingRow>
        </SettingsSection>
        <SettingsSection title={t('imgbed.settings.webdav')}>
          <SettingRow title={t('imgbed.settings.webdav_enabled')}>
            <Switch checked={value.webDAV.enabled} onChange={(next) => setValue({ ...value, webDAV: { ...value.webDAV, enabled: next } })} label={t('imgbed.settings.webdav_enabled')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.webdav_user')}>
            <Input value={value.webDAV.username} onChange={(event) => setValue({ ...value, webDAV: { ...value.webDAV, username: event.target.value } })} aria-label={t('imgbed.settings.webdav_user')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.webdav_password')}>
            <Input type="password" value={password} onChange={(event) => { setPassword(event.target.value); setClearPassword(false) }} placeholder={hasPassword ? '••••••••' : ''} aria-label={t('imgbed.settings.webdav_password')} trailing={hasPassword ? <Button type="button" size="sm" variant="ghost" className="h-auto px-0 text-[length:var(--text-10-5)] text-[var(--danger)]" onClick={() => { setPassword(''); setClearPassword(true) }}>{t('imgbed.settings.clear')}</Button> : undefined} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.webdav_channel')}>
            <Input value={value.webDAV.uploadChannel} onChange={(event) => setValue({ ...value, webDAV: { ...value.webDAV, uploadChannel: event.target.value } })} placeholder="cfr2" aria-label={t('imgbed.settings.webdav_channel')} />
          </SettingRow>
          <SettingRow title={t('imgbed.settings.webdav_channel_name')}>
            <Input value={value.webDAV.channelName} onChange={(event) => setValue({ ...value, webDAV: { ...value.webDAV, channelName: event.target.value } })} aria-label={t('imgbed.settings.webdav_channel_name')} />
          </SettingRow>
        </SettingsSection>
      </div>
      <div className="mt-3 flex justify-end"><Button loading={saving} onClick={() => void save({ ...value, webDAV: { ...value.webDAV, ...(password ? { password } : {}), ...(clearPassword ? { clearPassword: true } : {}) } }).then(() => { setPassword(''); setClearPassword(false) })}>{t('imgbed.settings.save')}</Button></div>
    </Panel>
  )
}

export function SecuritySettingsForm(): ReactElement {
  const { value, setValue, loaded, saving, save, extra, error, retry } = useGroup<ImgbedSecuritySettings>('security')
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [ipParamsText, setIpParamsText] = useState('')
  useEffect(() => {
    if (value) setIpParamsText(value.ipQuery.customApi.params.map((param) => `${param.key}=${param.value}`).join('\n'))
  }, [loaded])
  if (!loaded || !value) return <GroupLoad error={error} retry={retry} />
  const hasKey = Boolean(extra.hasModerateKey)
  const parseIpParams = (text: string): { key: string; value: string }[] => text.split('\n').map((line) => {
    const separator = line.indexOf('=')
    if (separator <= 0) return null
    const key = line.slice(0, separator).trim()
    const paramValue = line.slice(separator + 1).trim()
    return key ? { key, value: paramValue } : null
  }).filter((param): param is { key: string; value: string } => param !== null)
  return (
    <Panel>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label={t('imgbed.settings.white_list_mode')}><Switch checked={value.access.whiteListMode} onChange={(next) => setValue({ ...value, access: { ...value.access, whiteListMode: next } })} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.allowed_domains')}><Input value={value.access.allowedDomains} onChange={(event) => setValue({ ...value, access: { ...value.access, allowedDomains: event.target.value } })} placeholder={t('imgbed.settings.domains_placeholder')} /></Field>
        <Field label={t('imgbed.settings.allowed_client_origins')} hint={t('imgbed.settings.allowed_client_origins_hint')}><Input value={value.access.allowedClientOrigins.join(', ')} onChange={(event) => setValue({ ...value, access: { ...value.access, allowedClientOrigins: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) } })} placeholder={t('imgbed.settings.client_origins_placeholder')} /></Field>
        <Field label={t('imgbed.settings.image_transform')}><Switch checked={value.access.imageTransformEnabled} onChange={(next) => setValue({ ...value, access: { ...value.access, imageTransformEnabled: next } })} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.allowed_sizes')}><Input value={value.access.imageTransformAllowedSizes} onChange={(event) => setValue({ ...value, access: { ...value.access, imageTransformAllowedSizes: event.target.value } })} placeholder={t('imgbed.settings.sizes_placeholder')} /></Field>
        <Field label={t('imgbed.settings.moderation')} className="md:col-span-2"><Switch checked={value.moderate.enabled} onChange={(next) => setValue({ ...value, moderate: { ...value.moderate, enabled: next } })} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.moderation_channel')}><Select value={value.moderate.channel} onChange={(event) => setValue({ ...value, moderate: { ...value.moderate, channel: event.target.value as ImgbedSecuritySettings['moderate']['channel'] } })}><option value="moderatecontent.com">{t('imgbed.moderation.moderatecontent')}</option><option value="nsfwjs">{t('imgbed.moderation.nsfwjs')}</option></Select></Field>
        <Field label={t('imgbed.settings.moderation_key')}><Input type="password" value={apiKey} onChange={(event) => { setApiKey(event.target.value); setClearKey(false) }} placeholder={hasKey ? '••••••••' : ''} trailing={hasKey ? <button type="button" className="text-[length:var(--text-10-5)] text-[var(--danger)]" onClick={() => { setApiKey(''); setClearKey(true) }}>{t('imgbed.settings.clear')}</button> : undefined} /></Field>
        <Field label={t('imgbed.settings.nsfw_path')}><Input value={value.moderate.nsfwApiPath} onChange={(event) => setValue({ ...value, moderate: { ...value.moderate, nsfwApiPath: event.target.value } })} placeholder="https://nsfw.example.com/api" /></Field>
        <Field label={t('imgbed.settings.ip_query')}><Switch checked={value.ipQuery.enabled} onChange={(next) => setValue({ ...value, ipQuery: { ...value.ipQuery, enabled: next } })} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.ip_query_url')}><Input value={value.ipQuery.customApi.url} onChange={(event) => setValue({ ...value, ipQuery: { ...value.ipQuery, customApi: { ...value.ipQuery.customApi, url: event.target.value } } })} placeholder="https://ip.example.com/?ip={ip}" /></Field>
        <Field label={t('imgbed.settings.ip_query_fields')}><Input value={value.ipQuery.customApi.responseFields.join(', ')} onChange={(event) => setValue({ ...value, ipQuery: { ...value.ipQuery, customApi: { ...value.ipQuery.customApi, responseFields: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) } } })} placeholder={t('imgbed.settings.fields_placeholder')} /></Field>
        <Field label={t('imgbed.settings.ip_query_params')} hint={t('imgbed.settings.ip_query_params_hint')} className="md:col-span-2"><Textarea rows={2} value={ipParamsText} onChange={(event) => {
          const text = event.target.value
          setIpParamsText(text)
          setValue({ ...value, ipQuery: { ...value.ipQuery, customApi: { ...value.ipQuery.customApi, params: parseIpParams(text) } } })
        }} placeholder={t('imgbed.settings.ip_params_placeholder')} /></Field>
      </div>
      <div className="mt-3"><SaveRow saving={saving} save={() => save({ ...value, moderate: { ...value.moderate, moderateContentApiKey: apiKey, ...(clearKey ? { clearApiKey: true } : {}) } }).then(() => { setApiKey(''); setClearKey(false) })} /></div>
    </Panel>
  )
}

interface AiModelOption { id: string; label: string; providerLabel: string }

export function AiSettingsForm(): ReactElement {
  const { value, setValue, loaded, saving, save, error, retry } = useGroup<ImgbedAiSettings>('ai')
  const [models, setModels] = useState<AiModelOption[]>([])
  const [preferred, setPreferred] = useState('')
  useEffect(() => {
    imgbedApi<{ models: AiModelOption[] }>('/api/imgbed/ai/tags').then((result) => setModels(result.models)).catch((error: unknown) => {
      console.warn('[inkstone] Image bed AI models could not be loaded', error)
      setModels([])
    })
  }, [])
  useEffect(() => { if (value) setPreferred(value.preferredTags.join(', ')) }, [loaded])
  if (!loaded || !value) return <GroupLoad error={error} retry={retry} />
  return (
    <Panel>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label={t('imgbed.settings.ai_enabled')}><Switch checked={value.enabled} onChange={(next) => setValue({ ...value, enabled: next })} label={t('imgbed.settings.enabled')} /></Field>
        <Field label={t('imgbed.settings.ai_model')}><Select value={value.modelId} onChange={(event) => setValue({ ...value, modelId: event.target.value })}><option value="">—</option>{models.map((model) => <option key={model.id} value={model.id}>{model.label} · {model.providerLabel}</option>)}</Select>{!models.length && <p className="mt-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('imgbed.settings.no_models')}</p>}</Field>
        <Field label={t('imgbed.settings.ai_language')}><Select value={value.language} onChange={(event) => setValue({ ...value, language: event.target.value as ImgbedAiSettings['language'] })}><option value="zh-CN">{t('imgbed.language.zh')}</option><option value="en">{t('imgbed.language.en')}</option></Select></Field>
        <Field label={t('imgbed.settings.ai_max_tags')}><Input type="number" value={value.maxTags} onChange={(event) => setValue({ ...value, maxTags: Number(event.target.value) })} /></Field>
        <Field label={t('imgbed.settings.ai_prompt')} className="md:col-span-2"><Textarea value={value.prompt} onChange={(event) => setValue({ ...value, prompt: event.target.value })} rows={5} /></Field>
        <Field label={t('imgbed.settings.preferred_tags')} className="md:col-span-2"><Input value={preferred} onChange={(event) => setPreferred(event.target.value)} placeholder={t('imgbed.settings.tags_placeholder')} /></Field>
        <Field label={t('imgbed.settings.ai_request_deadline')}><Input type="number" min={5000} max={25000} step={1000} value={value.execution.requestDeadlineMs} onChange={(event) => setValue({ ...value, execution: { ...value.execution, requestDeadlineMs: Number(event.target.value) } })} /></Field>
        <Field label={t('imgbed.settings.ai_provider_timeout')}><Input type="number" min={1000} max={20000} step={500} value={value.execution.providerTimeoutMs} onChange={(event) => setValue({ ...value, execution: { ...value.execution, providerTimeoutMs: Number(event.target.value) } })} /></Field>
        <Field label={t('imgbed.settings.ai_max_batch')}><Input type="number" min={1} max={3} value={value.execution.maxBatchSize} onChange={(event) => setValue({ ...value, execution: { ...value.execution, maxBatchSize: Number(event.target.value) } })} /></Field>
        <Field label={t('imgbed.settings.ai_concurrency')}><Input type="number" min={1} max={2} value={value.execution.concurrency} onChange={(event) => setValue({ ...value, execution: { ...value.execution, concurrency: Number(event.target.value) } })} /></Field>
      </div>
      <div className="mt-3"><SaveRow saving={saving} save={() => save({ ...value, preferredTags: preferred.split(',').map((item) => item.trim()).filter(Boolean) })} /></div>
    </Panel>
  )
}
