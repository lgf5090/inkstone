/**
 * Music preferences: the account's server settings and this device's playback preferences.
 *
 * Controls write immediately (the store debounces server writes and rolls a failed one back), so
 * there is no save button that could disagree with what the player already applied.
 */
import { useEffect, useId, useState, type ReactElement, type ReactNode } from 'react'
import type { MessageKey } from '@shared/locales/en-US'
import { formatBytes, previewExportFilename } from '@shared/music/format'
import { MUSIC_ACCOUNT_PROVIDERS, MUSIC_STAGE_STYLES, type MusicQuality, type MusicSettings } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Input, Segmented, SettingRow, Slider, Switch } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { LoadingBlock } from '../../../components/feedback'
import { navigateToPath } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { CloudSourceSettings } from '../components/CloudSourceSettings'
import { ScrobbleSettings } from '../components/ScrobbleSettings'
import { ShortcutSettings } from '../components/ShortcutSettings'
import { SectionHeader } from '../components/SectionHeader'
import {
  LYRIC_FONT_SIZE_RANGE,
  LYRIC_LINE_HEIGHT_RANGE,
  MUSIC_CROSSFADE_RANGE,
  MUSIC_OFFLINE_LIMITS,
  useMusicSettings,
} from '../store/settings'
import { useMusicUi } from '../store/ui'
import { useMusicQuery } from '../query'
import { musicApi } from '../api'
import { clearAllLyricOffsets } from '../components/LyricPanel'
import { clearAllOfflineTracks } from '../offline/store'
import { clearBlocklist } from '../blocklist'

const QUALITY_OPTIONS: ReadonlyArray<{ value: MusicQuality; key: MessageKey }> = [
  { value: 'standard', key: 'music.quality.standard' },
  { value: 'higher', key: 'music.quality.higher' },
  { value: 'exhigh', key: 'music.quality.exhigh' },
  { value: 'lossless', key: 'music.quality.lossless' },
  { value: 'hires', key: 'music.quality.hires' },
  { value: 'jyeffect', key: 'music.quality.jyeffect' },
  { value: 'sky', key: 'music.quality.sky' },
  { value: 'jymaster', key: 'music.quality.jymaster' },
]

const DOWNLOAD_FORMATS: ReadonlyArray<{ value: MusicSettings['downloadFormat']; key: MessageKey | null; label?: string }> = [
  { value: 'auto', key: 'music.format.auto' },
  { value: 'mp3', key: null, label: 'MP3' },
  { value: 'flac', key: null, label: 'FLAC' },
  { value: 'm4a', key: null, label: 'M4A' },
]

const SINGLE_MODES: ReadonlyArray<{ value: 'replace' | 'append'; key: MessageKey }> = [
  { value: 'replace', key: 'music.settings.single_mode_replace' },
  { value: 'append', key: 'music.settings.single_mode_append' },
]

const ALIGN_MODES: ReadonlyArray<{ value: 'center' | 'left'; key: MessageKey }> = [
  { value: 'center', key: 'music.settings.lyrics_align_center' },
  { value: 'left', key: 'music.settings.lyrics_align_left' },
]

const TRANSITION_MODES: ReadonlyArray<{ value: 'gapless' | 'crossfade' | 'off'; key: MessageKey }> = [
  { value: 'gapless', key: 'music.settings.transition_gapless' },
  { value: 'crossfade', key: 'music.settings.transition_crossfade' },
  { value: 'off', key: 'music.settings.transition_off' },
]

const METHOD_MODES = [
  { value: 'GET', label: 'GET' },
  { value: 'POST', label: 'POST' },
] as const

type AccountProvider = (typeof MUSIC_ACCOUNT_PROVIDERS)[number]

function Section({
  title,
  children,
  disabled = false,
}: {
  title: string
  children: ReactNode
  disabled?: boolean
}): ReactElement {
  return (
    <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
      <SectionHeader title={title} className="pt-4" />
      <fieldset disabled={disabled} aria-label={title} className="min-w-0">
        {children}
      </fieldset>
    </section>
  )
}

export function MusicSettingsPage(): ReactElement {
  const server = useMusicSettings((state) => state.server)
  const serverLoaded = useMusicSettings((state) => state.serverLoaded)
  const local = useMusicSettings((state) => state.local)
  const serverStatus = useMusicSettings((state) => state.serverStatus)
  const serverError = useMusicSettings((state) => state.serverError)
  const loadServer = useMusicSettings((state) => state.loadServer)
  const saveServer = useMusicSettings((state) => state.saveServer)
  const setLocal = useMusicSettings((state) => state.setLocal)
  const setEq = useMusicSettings((state) => state.setEq)
  const clearSearchHistory = useMusicUi((state) => state.clearSearchHistory)
  const [storageMessage, setStorageMessage] = useState('')
  const [unbinding, setUnbinding] = useState(false)
  const transitionId = useId()
  const crossfadeId = useId()
  const [nameFormat, setNameFormat] = useState(server.downloadNameFormat)
  const [resolverUrl, setResolverUrl] = useState(server.customResolverUrl)
  const [resolverPath, setResolverPath] = useState(server.customResolverResponsePath)
  const account = useMusicQuery(() => musicApi.account(), [])

  useEffect(() => {
    void loadServer()
  }, [loadServer])

  useEffect(() => {
    setNameFormat(server.downloadNameFormat)
    setResolverUrl(server.customResolverUrl)
    setResolverPath(server.customResolverResponsePath)
  }, [server.downloadNameFormat, server.customResolverUrl, server.customResolverResponsePath])

  const save = (patch: Partial<MusicSettings>): void => {
    if (serverLoaded) saveServer(patch)
  }
  const saveSourceQuality = (provider: AccountProvider, value: string): void => {
    const next = { ...server.sourceQuality }
    if (value) next[provider] = value as Exclude<MusicQuality, 'original'>
    else delete next[provider]
    save({ sourceQuality: next })
  }
  const saveDownloadQuality = (provider: AccountProvider, value: string): void => {
    const next = { ...server.downloadQualityBySource }
    if (value) next[provider] = value as Exclude<MusicQuality, 'original'>
    else delete next[provider]
    save({ downloadQualityBySource: next })
  }
  const qualityOptions = QUALITY_OPTIONS.map((option) => ({ value: option.value, label: t(option.key) }))
  const sourceQualityOptions = [{ value: '', label: t('music.settings.source_quality.default') }, ...qualityOptions]
  const providerQualityOptions = (provider: AccountProvider) => {
    const supported: Record<string, readonly MusicQuality[] | null> = {
      netease: null,
      qq: ['standard', 'higher', 'exhigh', 'lossless'],
      kugou: ['standard', 'higher', 'exhigh', 'lossless'],
      bilibili: ['standard'],
    }
    const allowed = supported[provider]
    if (!allowed) return sourceQualityOptions
    return [
      { value: '', label: t('music.settings.source_quality.default') },
      ...qualityOptions.filter((option) => allowed.includes(option.value as MusicQuality)),
    ]
  }
  const providerLabel = (provider: AccountProvider): string =>
    t('music.settings.source_quality.provider_label', { provider: t(`music.settings.provider.${provider}` as MessageKey) })
  const downloadOptions = DOWNLOAD_FORMATS.map((option) => ({
    value: option.value,
    label: option.key ? t(option.key) : option.label ?? option.value,
  }))
  const singleModes = SINGLE_MODES.map((option) => ({ value: option.value, label: t(option.key) }))
  const alignModes = ALIGN_MODES.map((option) => ({ value: option.value, label: t(option.key) }))
  const transitionModes = TRANSITION_MODES.map((option) => ({ value: option.value, label: t(option.key) }))
  const offlineLimits = MUSIC_OFFLINE_LIMITS.map((limit) => ({
    value: String(limit),
    label: t('music.offline.limit_option', { size: limit }),
  }))

  return (
    <div className="music-settings">
      <SectionHeader level={1} title={t('music.settings.title')} description={t('music.settings.description')} />
      {serverError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger)]/8 px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
          <span>{t(serverError as MessageKey)}</span>
          {!serverLoaded && (
            <Button size="sm" variant="secondary" disabled={serverStatus === 'loading'} onClick={() => { void loadServer() }}>
              {t('music.error.retry')}
            </Button>
          )}
        </div>
      )}
      {serverStatus === 'loading' && <LoadingBlock label={t('common.loading')} />}

      <Section title={t('music.settings.account.title')}>
        <SettingRow
          title={t('music.settings.account.status')}
          description={t('music.settings.account.description')}
        >
          <div className="flex items-center gap-2">
            {account.status === 'loading' ? (
              <span role="status" className="text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">
                {t('common.loading')}
              </span>
            ) : account.status === 'error' ? (
              <div role="alert" className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--danger)]">
                <span>{t('music.error.title')}</span>
                <Button size="sm" variant="secondary" onClick={account.reload}>
                  {t('music.error.retry')}
                </Button>
              </div>
            ) : account.data?.account ? (
              <span className="text-[length:var(--text-12-5)] text-[var(--text-secondary)]">
                {account.data.account.nickname}
              </span>
            ) : (
              <span className="text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">
                {t('music.settings.account.disconnected')}
              </span>
            )}
            <Button size="sm" variant="secondary" onClick={() => navigateToPath('/music/login')}>
              {t(account.data?.account ? 'music.settings.account.manage' : 'music.settings.account.connect')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={unbinding}
              onClick={() => {
                setUnbinding(true)
                void Promise.all(
                  MUSIC_ACCOUNT_PROVIDERS.map((provider) =>
                    musicApi.logoutProvider(provider).catch(() => ({ ok: true as const }))),
                ).finally(() => {
                  setUnbinding(false)
                  setStorageMessage(t('music.settings.account.unbound_all'))
                  account.reload()
                })
              }}
            >
              {t('music.settings.account.unbind_all')}
            </Button>
          </div>
        </SettingRow>
        {storageMessage && (
          <p role="status" className="pb-3 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {storageMessage}
          </p>
        )}
      </Section>

      <ScrobbleSettings />

      {serverLoaded && <CloudSourceSettings />}

      <Section title={t('music.settings.playback.title')}>
        <SettingRow title={t('music.settings.quality.title')} description={t('music.settings.quality.description')}>
          <SelectMenu
            label={t('music.settings.quality.title')}
            value={server.quality}
            options={qualityOptions.filter((option) => option.value !== 'original')}
            disabled={!serverLoaded}
            onChange={(quality) => save({ quality: quality as MusicSettings['quality'] })}
          />
        </SettingRow>
        {MUSIC_ACCOUNT_PROVIDERS.map((provider) => (
          <SettingRow key={provider} title={providerLabel(provider)}>
            <SelectMenu
              label={providerLabel(provider)}
              value={server.sourceQuality[provider] ?? ''}
              options={providerQualityOptions(provider)}
              disabled={!serverLoaded}
              onChange={(value) => saveSourceQuality(provider, value)}
            />
          </SettingRow>
        ))}
        <SettingRow title={t('music.settings.autoplay.title')}>
          <Switch checked={server.autoPlay} disabled={!serverLoaded} onChange={(autoPlay) => save({ autoPlay })} label={t('music.settings.autoplay.title')} />
        </SettingRow>
        <SettingRow title={t('music.settings.transition.title')} description={t('music.settings.transition_hint')} controlId={transitionId}>
          <Segmented
            id={transitionId}
            value={local.transitionMode}
            options={transitionModes}
            onChange={(transitionMode) => setLocal({ transitionMode })}
            label={t('music.settings.transition.title')}
          />
        </SettingRow>
        {local.transitionMode === 'crossfade' && (
          <SettingRow title={t('music.settings.crossfade.title')} controlId={crossfadeId}>
            <Slider
              id={crossfadeId}
              label={t('music.settings.crossfade.title')}
              value={local.crossfadeSeconds}
              min={MUSIC_CROSSFADE_RANGE.min}
              max={MUSIC_CROSSFADE_RANGE.max}
              step={MUSIC_CROSSFADE_RANGE.step}
              suffix="s"
              onChange={(crossfadeSeconds) => setLocal({ crossfadeSeconds })}
            />
          </SettingRow>
        )}
        <SettingRow title={t('music.offline.limit')} description={t('music.offline.limit_hint')}>
          <SelectMenu
            label={t('music.offline.limit')}
            value={String(local.offlineLimitMb)}
            options={offlineLimits}
            onChange={(value) => setLocal({ offlineLimitMb: Number(value) })}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.pure_mode.title')} description={t('music.settings.pure_mode.description')}>
          <Switch checked={server.pureMode} disabled={!serverLoaded} onChange={(pureMode) => save({ pureMode })} label={t('music.settings.pure_mode.title')} />
        </SettingRow>
        <SettingRow title={t('music.eq.leveling')} description={t('music.eq.leveling_hint')}>
          <Switch
            checked={local.eq.leveling}
            onChange={(leveling) => setEq({ leveling })}
            label={t('music.eq.leveling')}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.normalize')} description={t('music.settings.normalize_hint')}>
          <Switch
            checked={local.normalize}
            onChange={(normalize) => setLocal({ normalize })}
            label={t('music.settings.normalize')}
          />
        </SettingRow>
        <SettingRow title={t('music.stage.style')} description={t('music.stage.style_hint')}>
          <Segmented
            value={local.stageStyle}
            options={MUSIC_STAGE_STYLES.map((style) => ({
              value: style,
              label: t(`music.stage.style.${style}` as MessageKey),
            }))}
            onChange={(stageStyle) => setLocal({ stageStyle })}
            label={t('music.stage.style')}
          />
        </SettingRow>
        <SettingRow title={t('music.stage.sparks')} description={t('music.stage.sparks_hint')}>
          <Switch
            checked={local.stageSparks}
            onChange={(stageSparks) => setLocal({ stageSparks })}
            label={t('music.stage.sparks')}
          />
        </SettingRow>
        <SettingRow title={t('music.comments.hot')} description={t('music.comments.hot_hint')}>
          <Switch
            checked={local.hotComments}
            onChange={(hotComments) => setLocal({ hotComments })}
            label={t('music.comments.hot')}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.single_mode.title')}>
          <Segmented
            value={server.singleTrackMode}
            options={singleModes}
            disabled={!serverLoaded}
            onChange={(singleTrackMode) => save({ singleTrackMode })}
            label={t('music.settings.single_mode.title')}
          />
        </SettingRow>
      </Section>

      <ShortcutSettings />

      <Section title={t('music.settings.download.title')} disabled={!serverLoaded}>
        <SettingRow title={t('music.settings.download_quality.title')}>
          <SelectMenu
            label={t('music.settings.download_quality.title')}
            value={server.downloadQuality}
            options={qualityOptions}
            onChange={(downloadQuality) => save({ downloadQuality: downloadQuality as MusicSettings['downloadQuality'] })}
          />
        </SettingRow>
        {MUSIC_ACCOUNT_PROVIDERS.map((provider) => (
          <SettingRow key={provider} title={providerLabel(provider)}>
            <SelectMenu
              label={providerLabel(provider)}
              value={server.downloadQualityBySource[provider] ?? ''}
              options={sourceQualityOptions}
              onChange={(value) => saveDownloadQuality(provider, value)}
            />
          </SettingRow>
        ))}
        <SettingRow
          title={t('music.settings.download_format.title')}
          description={t('music.settings.download_format.description')}
        >
          <SelectMenu
            label={t('music.settings.download_format.title')}
            value={server.downloadFormat}
            options={downloadOptions}
            onChange={(downloadFormat) => save({ downloadFormat: downloadFormat as MusicSettings['downloadFormat'] })}
          />
        </SettingRow>
        <SettingRow
          title={t('music.settings.download_concurrency.title')}
          description={t('music.settings.download_concurrency.description')}
        >
          <Slider
            label={t('music.settings.download_concurrency.title')}
            value={server.downloadConcurrency}
            min={1}
            max={5}
            step={1}
            onChange={(downloadConcurrency) => save({ downloadConcurrency })}
            suffix={String(server.downloadConcurrency)}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.download_name.title')} description={t('music.settings.download_name.description')}>
          <div className="flex flex-col items-end gap-1">
            <Input
              value={nameFormat}
              aria-label={t('music.settings.download_name.title')}
              onChange={(event) => setNameFormat(event.target.value)}
              onBlur={() => save({ downloadNameFormat: nameFormat })}
            />
            <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('music.settings.download_name.preview', { name: previewExportFilename(nameFormat) })}
            </span>
          </div>
        </SettingRow>
      </Section>

      <Section title={t('music.settings.lyrics.title')}>
        <SettingRow title={t('music.settings.lyrics_font.title')}>
          <Slider
            label={t('music.settings.lyrics_font.title')}
            value={local.lyrics.fontSize}
            min={LYRIC_FONT_SIZE_RANGE.min}
            max={LYRIC_FONT_SIZE_RANGE.max}
            step={1}
            onChange={(fontSize) => setLocal({ lyrics: { ...local.lyrics, fontSize } })}
            suffix={`${local.lyrics.fontSize}px`}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.lyrics_line_height.title')}>
          <Slider
            label={t('music.settings.lyrics_line_height.title')}
            value={local.lyrics.lineHeight}
            min={LYRIC_LINE_HEIGHT_RANGE.min}
            max={LYRIC_LINE_HEIGHT_RANGE.max}
            step={0.1}
            onChange={(lineHeight) => setLocal({ lyrics: { ...local.lyrics, lineHeight } })}
            suffix={local.lyrics.lineHeight.toFixed(1)}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.lyrics_translation.title')}>
          <Switch
            checked={local.lyrics.showTranslation}
            onChange={(showTranslation) => setLocal({ lyrics: { ...local.lyrics, showTranslation } })}
            label={t('music.settings.lyrics_translation.title')}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.lyrics_word.title')}>
          <Switch
            checked={local.lyrics.wordByWord}
            onChange={(wordByWord) => setLocal({ lyrics: { ...local.lyrics, wordByWord } })}
            label={t('music.settings.lyrics_word.title')}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.lyrics_blur.title')}>
          <Switch
            checked={local.lyrics.blurBackground}
            onChange={(blurBackground) => setLocal({ lyrics: { ...local.lyrics, blurBackground } })}
            label={t('music.settings.lyrics_blur.title')}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.lyrics_align.title')}>
          <Segmented
            value={local.lyrics.align}
            options={alignModes}
            onChange={(align) => setLocal({ lyrics: { ...local.lyrics, align } })}
            label={t('music.settings.lyrics_align.title')}
          />
        </SettingRow>
      </Section>

      <Section title={t('music.settings.sources.title')} disabled={!serverLoaded}>
        <SettingRow title={t('music.settings.sources_enabled.title')} description={t('music.settings.sources_enabled.description')}>
          <Switch
            checked={server.customResolverEnabled}
            onChange={(customResolverEnabled) => save({ customResolverEnabled })}
            label={t('music.settings.sources_enabled.title')}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.sources_url.title')} description={t('music.settings.sources_url.description')}>
          <Input
            value={resolverUrl}
            aria-label={t('music.settings.sources_url.title')}
            onChange={(event) => setResolverUrl(event.target.value)}
            onBlur={() => save({ customResolverUrl: resolverUrl })}
            placeholder="https://resolver.example.test/audio"
          />
        </SettingRow>
        <SettingRow title={t('music.settings.sources_method.title')}>
          <Segmented
            value={server.customResolverMethod}
            options={[...METHOD_MODES]}
            onChange={(customResolverMethod) => save({ customResolverMethod })}
            label={t('music.settings.sources_method.title')}
          />
        </SettingRow>
        <SettingRow title={t('music.settings.sources_path.title')} description={t('music.settings.sources_path.description')}>
          <Input
            value={resolverPath}
            aria-label={t('music.settings.sources_path.title')}
            onChange={(event) => setResolverPath(event.target.value)}
            onBlur={() => save({ customResolverResponsePath: resolverPath })}
            placeholder="data.url"
          />
        </SettingRow>
      </Section>

      <Section title={t('music.settings.storage.title')}>
        <SettingRow title={t('music.settings.storage_quota.title')} description={t('music.settings.storage_quota.description')}>
          <span className="text-[length:var(--text-12-5)] tabular-nums text-[var(--text-secondary)]">
            {formatBytes(server.storageQuotaBytes)}
          </span>
        </SettingRow>
        <SettingRow title={t('music.settings.storage_search.title')}>
          <Button size="sm" variant="secondary" onClick={clearSearchHistory}>
            {t('music.settings.storage_clear')}
          </Button>
        </SettingRow>
        <SettingRow title={t('music.settings.storage_lyrics.title')} description={t('music.settings.storage_lyrics.description')}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const removed = clearAllLyricOffsets()
              setStorageMessage(t('music.settings.storage_lyrics.cleared', { count: removed }))
            }}
          >
            {t('music.settings.storage_clear')}
          </Button>
        </SettingRow>
        <SettingRow title={t('music.settings.storage_offline.title')} description={t('music.settings.storage_offline.description')}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void clearAllOfflineTracks()
                .then((removed) => setStorageMessage(t('music.settings.storage_offline.cleared', { count: removed })))
                .catch(() => setStorageMessage(t('music.settings.storage_offline.failed')))
            }}
          >
            {t('music.settings.storage_clear')}
          </Button>
        </SettingRow>
        <SettingRow title={t('music.settings.storage_blocklist.title')} description={t('music.settings.storage_blocklist.description')}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              clearBlocklist()
              setStorageMessage(t('music.settings.storage_blocklist.cleared'))
            }}
          >
            {t('music.settings.storage_clear')}
          </Button>
        </SettingRow>
        {storageMessage && (
          <p role="status" className="py-3 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {storageMessage}
          </p>
        )}
      </Section>

    </div>
  )
}
