import { useEffect, useMemo, useState } from 'react'
import { Check, Loader2, Plus, Trash2 } from 'lucide-react'
import type { NavAiModel, NavApiToken } from '@shared/nav/api'
import {
  NAV_LIMITS,
  isHttpUrl,
  normalizeSearchSource,
  type NavCollection,
  type NavDisplaySettings,
  type NavSearchSettings,
  type NavSearchSource,
} from '@shared/nav/model'
import { Modal, confirm } from '../../components/overlay'
import { Button, IconButton } from '../../components/primitives'
import { Checkbox, Field, Input, Select, Segmented } from '../../components/form'
import { Tabs } from '../../components/tabs'
import { useUi } from '../../store/ui'
import { t } from '../../lib/i18n'
import { categoryDisplayName, navApi } from './api'
import { requestTokens, useNavStore } from './nav-store'
import { navErrorMessage, navErrorToast } from './errors'
import { copyText } from '../../lib/clipboard'

interface ModalProps {
  open: boolean
  onClose: () => void
}

type SettingsTab = 'display' | 'search' | 'ai' | 'share' | 'api' | 'collections'

export function NavSettingsModal({ open, onClose }: ModalProps) {
  const settings = useNavStore((state) => state.settings)
  const categories = useNavStore((state) => state.categories)
  const saveDisplay = useNavStore((state) => state.saveDisplay)
  const saveSearch = useNavStore((state) => state.saveSearch)
  const saveAiModel = useNavStore((state) => state.saveAiModel)
  const toast = useUi((state) => state.toast)
  const [tab, setTab] = useState<SettingsTab>('display')
  const [display, setDisplay] = useState<NavDisplaySettings>(settings.display)
  const [search, setSearch] = useState<NavSearchSettings>(settings.search)
  const [modelId, setModelId] = useState(settings.ai.modelId)
  const [models, setModels] = useState<NavAiModel[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [apiTokens, setApiTokens] = useState<NavApiToken[]>([])
  const [tokenName, setTokenName] = useState('')
  const [tokenScope, setTokenScope] = useState<'read' | 'read_write'>('read')
  const [tokenExpiry, setTokenExpiry] = useState('0')
  const [createdToken, setCreatedToken] = useState<string | null>(null)
  const [tokensLoading, setTokensLoading] = useState(false)
  const [tokensError, setTokensError] = useState<string | null>(null)
  const [collections, setCollections] = useState<NavCollection[]>([])
  const [collectionForm, setCollectionForm] = useState({ title: '', slug: '', description: '', categoryId: '', enabled: true })
  const [collectionsError, setCollectionsError] = useState<string | null>(null)
  const [collectionBusy, setCollectionBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const initial = useMemo(() => JSON.stringify({ display: settings.display, search: settings.search, modelId: settings.ai.modelId }), [settings])
  const dirty = JSON.stringify({ display, search, modelId }) !== initial
  const displayDirty = JSON.stringify(display) !== JSON.stringify(settings.display)
  const searchDirty = JSON.stringify(search) !== JSON.stringify(settings.search)
  const modelDirty = modelId !== settings.ai.modelId

  useEffect(() => {
    if (!open) return
    setDisplay(settings.display)
    setSearch(settings.search)
    setModelId(settings.ai.modelId)
    setTab('display')
    setModelsLoading(true)
    setModelsError(null)
    let active = true
    navApi.aiModels()
      .then((result) => { if (active) setModels(result.models) })
      .catch((error) => {
        if (!active) return
        setModels([])
        setModelsError(navErrorMessage(error))
      })
      .finally(() => { if (active) setModelsLoading(false) })
    return () => { active = false }
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    setTokensLoading(true)
    setTokensError(null)
    void navApi.listApiTokens()
      .then((result) => { if (active) setApiTokens(result.tokens) })
      .catch((error) => { if (active) setTokensError(navErrorMessage(error)) })
      .finally(() => { if (active) setTokensLoading(false) })
    return () => { active = false }
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    void navApi.listCollections(requestTokens(useNavStore.getState().unlocks))
      .then((result) => { if (active) setCollections(result.collections) })
      .catch((error) => { if (active) setCollectionsError(navErrorMessage(error)) })
    return () => { active = false }
  }, [open])

  async function requestClose() {
    if (dirty && !(await confirm({ title: t('nav.settings.dirty'), tone: 'danger', confirmLabel: t('nav.close') }))) return
    onClose()
  }

  async function save() {
    if (!dirty) return
    setSaving(true)
    try {
      if (displayDirty) {
        const value = { ...display, navTitle: display.navTitle.trim() }
        await saveDisplay(value)
        setDisplay(value)
      }
      if (searchDirty) {
        const sourceIds = new Set<string>()
        const sources: NavSearchSource[] = []
        for (const raw of search.sources) {
          const normalized = normalizeSearchSource(raw)
          if (!normalized) {
            // The field label is not a reason: say the rule the row broke, the one the inline error gives.
            toast({ title: t('nav.settings.source_url_error'), tone: 'danger' })
            return
          }
          if (sourceIds.has(normalized.id)) normalized.id = `${normalized.id}-${sources.length}`
          if (sources.length >= NAV_LIMITS.searchSources) break
          sourceIds.add(normalized.id)
          sources.push(normalized)
        }
        const selectedSourceId = sources.some((source) => source.id === search.selectedSourceId)
          ? search.selectedSourceId
          : sources.find((source) => source.enabled)?.id ?? null
        const value = { ...search, sources, selectedSourceId }
        await saveSearch(value)
        setSearch(value)
      }
      if (modelDirty) await saveAiModel(modelId)
      toast({ title: t('nav.settings.saved'), tone: 'success' })
    } catch (error) {
      toast({ ...navErrorToast(error) , tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  function addSource() {
    setSearch((current) => ({
      ...current,
      sources: [...current.sources, { id: `custom-${Date.now().toString(36)}`, name: '', url: '', icon: null, enabled: true, createdAt: Date.now() }],
    }))
  }

  function patchSource(id: string, patch: Partial<NavSearchSource>): void {
    setSearch((current) => ({ ...current, sources: current.sources.map((source) => source.id === id ? { ...source, ...patch } : source) }))
  }

  function removeSource(id: string): void {
    setSearch((current) => {
      const sources = current.sources.filter((source) => source.id !== id)
      return {
        ...current,
        sources,
        selectedSourceId: current.selectedSourceId === id ? sources.find((source) => source.enabled)?.id ?? null : current.selectedSourceId,
      }
    })
  }

  async function createToken(): Promise<void> {
    if (!tokenName.trim() || tokensLoading) return
    setTokensLoading(true)
    try {
      const days = Number(tokenExpiry)
      const result = await navApi.createApiToken(tokenName.trim(), {
        scope: tokenScope,
        expiresAt: days > 0 ? Date.now() + days * 24 * 60 * 60 * 1000 : null,
      })
      setApiTokens((current) => [result.tokenInfo, ...current])
      setCreatedToken(result.token)
      setTokenName('')
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setTokensLoading(false)
    }
  }

  async function revokeToken(id: string): Promise<void> {
    if (tokensLoading) return
    if (!(await confirm({ title: t('nav.settings.token_revoke'), confirmLabel: t('nav.delete'), tone: 'danger' }))) return
    setTokensLoading(true)
    try {
      await navApi.revokeApiToken(id)
      setApiTokens((current) => current.filter((token) => token.id !== id))
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setTokensLoading(false)
    }
  }

  async function createCollection(): Promise<void> {
    if (collectionBusy || !collectionForm.title.trim() || !collectionForm.slug.trim() || !collectionForm.categoryId) return
    setCollectionBusy(true)
    try {
      const result = await navApi.saveCollection({ ...collectionForm, title: collectionForm.title.trim(), slug: collectionForm.slug.trim().toLowerCase() }, undefined, requestTokens(useNavStore.getState().unlocks))
      setCollections((current) => [result.collection, ...current])
      setCollectionForm({ title: '', slug: '', description: '', categoryId: categories[0]?.id ?? '', enabled: true })
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setCollectionBusy(false)
    }
  }

  async function toggleCollection(collection: NavCollection): Promise<void> {
    if (collectionBusy) return
    setCollectionBusy(true)
    try {
      const result = await navApi.saveCollection({ slug: collection.slug, title: collection.title, description: collection.description, categoryId: collection.categoryId, enabled: !collection.enabled }, collection.id, requestTokens(useNavStore.getState().unlocks))
      setCollections((current) => current.map((item) => item.id === collection.id ? result.collection : item))
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setCollectionBusy(false)
    }
  }

  async function removeCollection(collection: NavCollection): Promise<void> {
    if (collectionBusy) return
    if (!(await confirm({ title: t('nav.collections.delete_confirm'), description: collection.title, confirmLabel: t('nav.delete'), tone: 'danger' }))) return
    setCollectionBusy(true)
    try {
      await navApi.deleteCollection(collection.id)
      setCollections((current) => current.filter((item) => item.id !== collection.id))
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setCollectionBusy(false)
    }
  }

  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const bookmarklet = `javascript:(()=>{window.open('${origin}/nav?add_url='+encodeURIComponent(location.href)+'&add_title='+encodeURIComponent(document.title),'_blank','noopener')})()`
  const shareTarget = `${origin}/share-target?target=nav`

  async function copyEntry(value: string, message: string): Promise<void> {
    if (await copyText(value)) toast({ title: message, tone: 'success' })
    else toast({ title: t('nav.error.generic'), tone: 'danger' })
  }

  return (
    <Modal open={open} onClose={() => void requestClose()} className="nav-surface" title={t('nav.settings.title')} width={640}>
      <div className="flex flex-col gap-4">
        <div className="relative">
          <Tabs
            value={tab}
            label={t('nav.settings.title')}
            panelId="nav-settings-panel"
            onChange={(value) => setTab(value as SettingsTab)}
            className="pr-6"
            items={[
              { id: 'display', label: t('nav.settings.display') },
              { id: 'search', label: t('nav.settings.search') },
              { id: 'ai', label: t('nav.settings.ai') },
              { id: 'share', label: t('nav.settings.share') },
              { id: 'api', label: t('nav.settings.api') },
              { id: 'collections', label: t('nav.collections.title') },
            ]}
          />
          <span className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-[var(--bg-overlay)] to-transparent md:hidden" aria-hidden="true" />
        </div>
        <div id="nav-settings-panel" role="tabpanel" aria-labelledby={`nav-settings-panel-tab-${tab}`} tabIndex={0} className="min-h-0 rounded-[var(--r-sm)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
        {tab === 'display' && (
          <div className="flex flex-col gap-3">
            <Field label={t('nav.settings.nav_title')}>
              <Input value={display.navTitle} onChange={(event) => setDisplay({ ...display, navTitle: event.target.value })} placeholder={t('nav.title')} maxLength={NAV_LIMITS.navTitle} />
            </Field>
            <Field label={t('nav.settings.card_style')}>
              <Segmented value={display.cardStyle} onChange={(value) => setDisplay({ ...display, cardStyle: value as NavDisplaySettings['cardStyle'] })} options={[{ value: 'detailed', label: t('nav.card_detailed') }, { value: 'simple', label: t('nav.card_simple') }]} />
            </Field>
            <Field label={t('nav.settings.layout')}>
              <Segmented value={display.layout} onChange={(value) => setDisplay({ ...display, layout: value as NavDisplaySettings['layout'] })} options={[{ value: 'grid', label: t('nav.settings.layout_grid') }, { value: 'list', label: t('nav.settings.layout_list') }]} />
            </Field>
            <Field label={t('nav.settings.density')}>
              <Segmented value={display.density} onChange={(value) => setDisplay({ ...display, density: value as NavDisplaySettings['density'] })} options={[{ value: 'comfortable', label: t('nav.settings.density_comfortable') }, { value: 'compact', label: t('nav.settings.density_compact') }]} />
            </Field>
            <Field label={t('nav.settings.health_schedule')}>
              <Select value={display.healthSchedule} onChange={(event) => setDisplay({ ...display, healthSchedule: event.target.value as NavDisplaySettings['healthSchedule'] })}>
                <option value="off">{t('nav.settings.health_off')}</option>
                <option value="daily">{t('nav.settings.health_daily')}</option>
                <option value="weekly">{t('nav.settings.health_weekly')}</option>
              </Select>
            </Field>
            {display.layout === 'grid' && (
              <Field label={t('nav.settings.columns')}>
                <Segmented value={String(display.columns)} onChange={(value) => setDisplay({ ...display, columns: value === 'auto' ? 'auto' : Number(value) as 2 | 3 | 4 })} options={[{ value: 'auto', label: t('nav.settings.columns_auto') }, { value: '2', label: '2' }, { value: '3', label: '3' }, { value: '4', label: '4' }]} />
              </Field>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('nav.settings.recent_count')}>
                <Input type="number" min={0} max={NAV_LIMITS.recentLinks} value={display.recentLinksCount} onChange={(event) => setDisplay({ ...display, recentLinksCount: Math.max(0, Math.min(NAV_LIMITS.recentLinks, Number(event.target.value) || 0)) })} />
              </Field>
              <Field label={t('nav.settings.frequent_count')}>
                <Input type="number" min={0} max={NAV_LIMITS.frequentLinks} value={display.frequentLinksCount} onChange={(event) => setDisplay({ ...display, frequentLinksCount: Math.max(0, Math.min(NAV_LIMITS.frequentLinks, Number(event.target.value) || 0)) })} />
              </Field>
            </div>
            <Checkbox checked={display.autoFetchIcon} onChange={(checked) => setDisplay({ ...display, autoFetchIcon: checked })} label={t('nav.settings.auto_icon')} />
            <Checkbox checked={display.openInNewTab} onChange={(checked) => setDisplay({ ...display, openInNewTab: checked })} label={t('nav.settings.open_new_tab')} />
            <Checkbox checked={display.offlineLibrary} onChange={(checked) => setDisplay({ ...display, offlineLibrary: checked })} label={t('nav.settings.offline_library')} />
            {display.offlineLibrary && <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('nav.settings.offline_hint')}</p>}
          </div>
        )}
        {tab === 'search' && (
          <div className="flex flex-col gap-3">
            <Field label={t('nav.settings.mode')}>
              <Segmented value={search.mode} onChange={(value) => setSearch({ ...search, mode: value as NavSearchSettings['mode'] })} options={[{ value: 'internal', label: t('nav.search.internal') }, { value: 'external', label: t('nav.search.external') }]} />
            </Field>
            <Field label={t('nav.settings.selected_source')}>
              <Select value={search.selectedSourceId ?? ''} onChange={(event) => setSearch({ ...search, selectedSourceId: event.target.value || null })}>
                <option value="">—</option>
                {search.sources.filter((source) => source.enabled).map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
              </Select>
            </Field>
            <div className="flex items-center justify-between">
              <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{t('nav.settings.sources')}</span>
              <Button size="sm" variant="secondary" icon={<Plus size={13} />} onClick={addSource}>{t('nav.settings.add_source')}</Button>
            </div>
            <div className="flex flex-col gap-2">
              {search.sources.map((source) => (
                <div key={source.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="grid gap-2 sm:grid-cols-[1fr_1.6fr_auto]">
                    <Input value={source.name} onChange={(event) => patchSource(source.id, { name: event.target.value })} placeholder={t('nav.settings.source_name')} maxLength={NAV_LIMITS.searchSourceName} aria-label={t('nav.settings.source_name')} />
                    <Input
                      value={source.url}
                      onChange={(event) => patchSource(source.id, { url: event.target.value })}
                      placeholder="https://example.com/search?q={query}"
                      aria-label={t('nav.settings.source_url')}
                      aria-invalid={source.url && !(isHttpUrl(source.url) && source.url.includes('{query}')) ? true : undefined}
                      aria-describedby={source.url && !(isHttpUrl(source.url) && source.url.includes('{query}')) ? `nav-source-url-${source.id}` : undefined}
                    />
                    <div className="flex items-center gap-1">
                      <Checkbox checked={source.enabled} onChange={(checked) => patchSource(source.id, { enabled: checked })} ariaLabel={t('nav.settings.source_enabled')} />
                      <IconButton label={t('nav.settings.remove_source')} onClick={() => removeSource(source.id)}><Trash2 size={14} /></IconButton>
                    </div>
                  </div>
                  <Input className="mt-2" value={source.icon ?? ''} onChange={(event) => patchSource(source.id, { icon: event.target.value || null })} placeholder={t('nav.settings.source_icon')} aria-label={t('nav.settings.source_icon')} />
                  {source.url && !(isHttpUrl(source.url) && source.url.includes('{query}')) && (
                    <p id={`nav-source-url-${source.id}`} role="alert" className="mt-1 text-[length:var(--text-11)] text-[var(--danger)]">{t('nav.settings.source_url_error')}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {tab === 'share' && (
          <div className="flex flex-col gap-3">
            <Field label={t('nav.settings.bookmarklet')} hint={t('nav.settings.bookmarklet_hint')}>
              <div className="flex flex-wrap items-center gap-2">
                <Input readOnly value={bookmarklet} aria-label={t('nav.settings.bookmarklet')} className="min-w-0 flex-1 font-mono" />
                <Button size="sm" variant="secondary" onClick={() => void copyEntry(bookmarklet, t('nav.settings.copied'))}>{t('nav.copy')}</Button>
              </div>
            </Field>
            <Field label={t('nav.settings.share_target')} hint={t('nav.settings.share_target_hint')}>
              <div className="flex flex-wrap items-center gap-2">
                <Input readOnly value={shareTarget} aria-label={t('nav.settings.share_target')} className="min-w-0 flex-1" />
                <Button size="sm" variant="secondary" onClick={() => void copyEntry(shareTarget, t('nav.settings.copied'))}>{t('nav.copy')}</Button>
              </div>
            </Field>
          </div>
        )}
        {tab === 'collections' && (
          <div className="flex flex-col gap-3">
            <p className="text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">{t('nav.collections.hint')}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label={t('nav.collections.name')}>
                <Input value={collectionForm.title} onChange={(event) => setCollectionForm((current) => ({ ...current, title: event.target.value }))} maxLength={NAV_LIMITS.title} />
              </Field>
              <Field label={t('nav.collections.slug')}>
                <Input value={collectionForm.slug} onChange={(event) => setCollectionForm((current) => ({ ...current, slug: event.target.value }))} maxLength={48} placeholder="my-links" />
              </Field>
            </div>
            <Field label={t('nav.collections.description')}>
              <Input value={collectionForm.description} onChange={(event) => setCollectionForm((current) => ({ ...current, description: event.target.value }))} maxLength={NAV_LIMITS.description} />
            </Field>
            <Field label={t('nav.collections.category')}>
              <Select value={collectionForm.categoryId} onChange={(event) => setCollectionForm((current) => ({ ...current, categoryId: event.target.value }))}>
                <option value="">{t('nav.collections.category')}</option>
                {categories.map((category) => <option key={category.id} value={category.id}>{categoryDisplayName(category.name, category.kind)}</option>)}
              </Select>
            </Field>
            <div className="flex items-center justify-between gap-2">
              <Checkbox checked={collectionForm.enabled} onChange={(enabled) => setCollectionForm((current) => ({ ...current, enabled }))} label={t('nav.collections.enabled')} />
              <Button size="sm" variant="primary" loading={collectionBusy} disabled={collectionBusy || !collectionForm.title.trim() || !collectionForm.slug.trim() || !collectionForm.categoryId} onClick={() => void createCollection()}>{t('nav.collections.create')}</Button>
            </div>
            {collectionsError && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{collectionsError}</p>}
            {collections.map((collection) => (
              <div key={collection.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{collection.title}</p>
                    <p className="truncate text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{[origin, 'nav-collections', collection.slug].join('/')}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Checkbox checked={collection.enabled} disabled={collectionBusy} onChange={() => void toggleCollection(collection)} label={t('nav.collections.enabled')} />
                    <Button size="sm" variant="ghost" onClick={() => void copyEntry([origin, 'nav-collections', collection.slug].join('/'), t('nav.settings.copied'))}>{t('nav.copy')}</Button>
                    <Button size="sm" variant="ghost" disabled={collectionBusy} onClick={() => void removeCollection(collection)}>{t('nav.delete')}</Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        {tab === 'api' && (
          <div className="flex flex-col gap-3">
            <Field label={t('nav.settings.token_base')} hint={t('nav.settings.token_hint')}>
              <Input readOnly value={`${origin}/api/public/nav`} aria-label={t('nav.settings.token_base')} />
            </Field>
            <Field label={t('nav.settings.token_name')}>
              <div className="flex flex-wrap gap-2">
                <Input value={tokenName} onChange={(event) => setTokenName(event.target.value)} maxLength={60} placeholder={t('nav.settings.token_name')} className="min-w-0 flex-1" />
                <Select aria-label={t('nav.settings.token_scope')} value={tokenScope} onChange={(event) => setTokenScope(event.target.value === 'read_write' ? 'read_write' : 'read')}>
                  <option value="read">{t('nav.settings.token_scope_read')}</option>
                  <option value="read_write">{t('nav.settings.token_scope_write')}</option>
                </Select>
                <Select aria-label={t('nav.settings.token_expiry')} value={tokenExpiry} onChange={(event) => setTokenExpiry(event.target.value)}>
                  <option value="0">{t('nav.settings.token_expiry_never')}</option>
                  <option value="30">{t('nav.settings.token_expiry_30')}</option>
                  <option value="90">{t('nav.settings.token_expiry_90')}</option>
                  <option value="365">{t('nav.settings.token_expiry_365')}</option>
                </Select>
                <Button size="sm" variant="primary" loading={tokensLoading} disabled={!tokenName.trim()} onClick={() => void createToken()}>{t('nav.settings.token_create')}</Button>
              </div>
            </Field>
            {createdToken && (
              <Field label={t('nav.settings.token_created')}>
                <div className="flex gap-2">
                  <Input readOnly value={createdToken} aria-label={t('nav.settings.token_created')} className="font-mono" />
                  <Button size="sm" variant="secondary" onClick={() => void copyEntry(createdToken, t('nav.settings.copied'))}>{t('nav.copy')}</Button>
                </div>
              </Field>
            )}
            {tokensError && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{tokensError}</p>}
            <div className="flex flex-col gap-2">
              {apiTokens.map((token) => (
                <div key={token.id} className="flex items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                  <div className="min-w-0">
                    <p className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{token.name}</p>
                    <p className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                      {new Date(token.createdAt).toLocaleDateString()} · {t(token.scope === 'read_write' ? 'nav.settings.token_scope_write' : 'nav.settings.token_scope_read')}
                      {token.expiresAt ? ` · ${t('nav.settings.token_expires', { date: new Date(token.expiresAt).toLocaleDateString() })}` : ''}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" disabled={tokensLoading} onClick={() => void revokeToken(token.id)}>{t('nav.settings.token_revoke')}</Button>
                </div>
              ))}
            </div>
          </div>
        )}
        {tab === 'ai' && (
          <div className="flex flex-col gap-3">
            <Field label={t('nav.settings.ai_model')} hint={t('nav.settings.ai_hint')}>
              <Select value={modelId} onChange={(event) => setModelId(event.target.value)} disabled={modelsLoading || models.length === 0}>
                <option value="">{modelsLoading ? '…' : t('nav.settings.ai_model')}</option>
                {models.filter((model) => model.available).map((model) => <option key={model.id} value={model.id}>{model.label}{model.providerLabel ? ` · ${model.providerLabel}` : ''}</option>)}
              </Select>
            </Field>
            {modelsError && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{modelsError}</p>}
            {!modelsLoading && !modelsError && models.filter((model) => model.available).length === 0 && (
              <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('nav.settings.no_model')}</p>
            )}
            {modelsLoading && <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('nav.loading')}</p>}
          </div>
        )}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => void requestClose()}>{t('nav.close')}</Button>
          <Button onClick={() => void save()} loading={saving} disabled={!dirty} icon={saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}>{t('nav.save')}</Button>
        </div>
      </div>
    </Modal>
  )
}
