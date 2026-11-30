import { useEffect, useMemo, useRef, useState } from 'react'
import { Globe2, ImagePlus, Loader2, Pin, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import type { NavLink } from '@shared/nav/model'
import { extractDomain, initialFor, NAV_LIMITS, NAV_UNCATEGORIZED, normalizeLinkUrl, normalizeNavTags, semanticUrlKey } from '@shared/nav/model'
import { faviconUrl } from '@shared/nav/favicon-paths'
import { Modal, confirm } from '../../components/overlay'
import { Button, IconButton } from '../../components/primitives'
import { Checkbox, Field, Input, Select, Textarea } from '../../components/form'
import { useUi } from '../../store/ui'
import { t } from '../../lib/i18n'
import { navApi, categoryOptions } from './api'
import { navErrorToast } from './errors'
import { useNavStore } from './nav-store'

interface Props {
  open: boolean
  link: NavLink | null
  initial?: { title: string; url: string } | null
  defaultCategoryId?: string
  onClose: () => void
}

const DEBOUNCE_MS = 500

export function NavLinkEditor({ open, link, initial, defaultCategoryId, onClose }: Props) {
  const categories = useNavStore((state) => state.categories)
  const links = useNavStore((state) => state.links)
  const settings = useNavStore((state) => state.settings)
  const createCategory = useNavStore((state) => state.createCategory)
  const createLink = useNavStore((state) => state.createLink)
  const updateLink = useNavStore((state) => state.updateLink)
  const deleteLink = useNavStore((state) => state.deleteLink)
  const toast = useUi((state) => state.toast)
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [icon, setIcon] = useState('')
  const [description, setDescription] = useState('')
  const [tagText, setTagText] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [pinned, setPinned] = useState(false)
  const [batchMode, setBatchMode] = useState(false)
  const [autoFetch, setAutoFetch] = useState(settings.display.autoFetchIcon)
  const [saving, setSaving] = useState(false)
  const [iconBusy, setIconBusy] = useState<'fetch' | 'detect' | 'upload' | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [metadataBusy, setMetadataBusy] = useState(false)
  const [iconBroken, setIconBroken] = useState(false)
  const [aiAvailable, setAiAvailable] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const epochRef = useRef(0)
  const iconRequestRef = useRef(0)
  const aiRequestRef = useRef(0)
  const metadataRequestRef = useRef(0)
  const options = useMemo(() => categoryOptions(categories), [categories])

  useEffect(() => {
    ++epochRef.current
    if (!open) {
      setSaving(false)
      setIconBusy(null)
      setAiBusy(false)
      setMetadataBusy(false)
      if (fileRef.current) fileRef.current.value = ''
      return
    }
    const first = categories.find((category) => !category.parentId)?.id ?? ''
    const preferred = defaultCategoryId && categories.some((category) => category.id === defaultCategoryId) ? defaultCategoryId : first
    setTitle(link?.title ?? initial?.title ?? '')
    setUrl(link?.url ?? initial?.url ?? '')
    setIcon(link?.icon ?? '')
    setDescription(link?.description ?? '')
    setTagText(link?.tags?.join(', ') ?? '')
    setCategoryId(link?.categoryId ?? preferred)
    setPinned(link?.pinned ?? false)
    setBatchMode(false)
    setAutoFetch(settings.display.autoFetchIcon)
    setIconBroken(false)
    // Seeded on the closed→open edge only. This effect also depended on `categories` and `settings`, whose
    // array identity changes on every store refresh — so an assistant write while the dialog was open
    // wiped whatever the reader had typed. The category is backfilled by the effect below instead.
  }, [open])

  useEffect(() => {
    if (!open) return
    epochRef.current += 1
    setIconBusy(null)
    setAiBusy(false)
    setIconBroken(false)
    if (fileRef.current) fileRef.current.value = ''
  }, [open, url])

  useEffect(() => {
    if (!open) return
    void navApi.aiModels().then((result) => setAiAvailable(result.available)).catch(() => setAiAvailable(false))
  }, [open])

  useEffect(() => () => {
    epochRef.current += 1
  }, [])

  useEffect(() => {
    // Data can arrive after the dialog opens (the ?add_url deep link does exactly that), so the folder is
    // filled in as soon as there is one — without re-seeding the fields the reader is typing into.
    if (!open || categoryId) return
    const first = categories.find((category) => !category.parentId)?.id ?? ''
    if (first) setCategoryId(first)
  }, [open, categoryId, categories])

  useEffect(() => {
    if (!open || link || !autoFetch || icon.trim()) return
    // `iconBroken` is the memory that a fetch already produced something this browser could not render.
    // Without it, clearing the field on error re-armed this effect, and the two looped for as long as the
    // dialog stayed open.
    if (iconBroken) return
    if (!/^https?:\/\//i.test(url)) return
    const epoch = epochRef.current
    const sequence = ++iconRequestRef.current
    const timer = window.setTimeout(() => {
      void (async () => {
        const domain = extractDomain(url)
        if (!domain) return
        try {
          const cached = await navApi.favicon(domain)
          if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
          if (cached.icon) {
            setIcon(cached.icon)
            return
          }
          const origin = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).origin
          const captured = await navApi.captureIcon(faviconUrl(origin))
          if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
          setIcon(captured.icon.url)
          await navApi.cacheFavicon(domain, captured.icon.url)
        } catch (error) {
          console.warn('[inkstone] Automatic navigation icon fetch failed:', error)
        }
      })()
    }, DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [open, link, autoFetch, icon, iconBroken, url])

  function validate(): string | null {
    if (!title.trim() || !url.trim()) return t('nav.link.required')
    if (!normalizeLinkUrl(url)) return t('nav.link.invalid_url')
    return null
  }

  function updateUrl(next: string): void {
    // Invalidate at the input boundary, before a request can settle in the same event turn.
    epochRef.current += 1
    setIconBusy(null)
    setAiBusy(false)
    setIconBroken(false)
    setUrl(next)
  }

  function closeEditor(): void {
    epochRef.current += 1
    setSaving(false)
    setIconBusy(null)
    setAiBusy(false)
    if (fileRef.current) fileRef.current.value = ''
    onClose()
  }

  async function ensureCategory(): Promise<string> {
    if (categoryId && categories.some((category) => category.id === categoryId)) return categoryId
    const created = await createCategory({ name: NAV_UNCATEGORIZED, icon: 'bookmark', parentId: null, passwordMode: 'none' })
    return created.id
  }

  async function save() {
    const invalid = validate()
    if (invalid) {
      toast({ title: invalid, tone: 'danger' })
      return
    }
    setSaving(true)
    try {
      const normalized = normalizeLinkUrl(url)!
      if (!link) {
        const duplicate = links.find((item) => semanticUrlKey(item.url) === semanticUrlKey(normalized))
        if (duplicate) {
          const keep = await confirm({
            title: t('nav.link.duplicate'),
            description: `${duplicate.title} · ${duplicate.url} — ${t('nav.link.duplicate_hint')}`,
            confirmLabel: t('nav.add'),
          })
          if (!keep) {
            setSaving(false)
            return
          }
        }
      }
      const targetCategory = await ensureCategory()
      const body = {
        title: title.trim(),
        url: normalized,
        icon: icon.trim() || null,
        description: description.trim() || null,
        tags: normalizeNavTags(tagText.split(',')),
        categoryId: targetCategory,
        pinned,
      }
      if (link) await updateLink(link.id, body)
      else await createLink(body)
      const domain = extractDomain(normalized)
      if (domain && icon.startsWith('http')) await navApi.cacheFavicon(domain, icon.trim()).catch((error) => console.warn('[inkstone] Navigation favicon cache write failed:', error))
      toast({ title: link ? t('nav.link.saved') : t('nav.link.added'), tone: 'success' })
      if (batchMode && !link) {
        setTitle('')
        setUrl('')
        setIcon('')
        setDescription('')
        setPinned(false)
      } else {
        closeEditor()
      }
    } catch (error) {
      toast({ ...navErrorToast(error) , tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!link) return
    if (!(await confirm({ title: t('nav.link.delete_confirm'), tone: 'danger', confirmLabel: t('nav.delete') }))) return
    try {
      await deleteLink(link.id)
      closeEditor()
    } catch (error) {
      toast({ ...navErrorToast(error) , tone: 'danger' })
    }
  }

  async function fetchIcon(manual: boolean) {
    if (!url.trim()) {
      if (manual) toast({ title: t('nav.link.required'), tone: 'danger' })
      return
    }
    const epoch = epochRef.current
    const sequence = ++iconRequestRef.current
    const requestUrl = url.trim()
    setIconBusy('fetch')
    try {
      const origin = new URL(/^https?:\/\//i.test(requestUrl) ? requestUrl : `https://${requestUrl}`).origin
      const captured = await navApi.captureIcon(faviconUrl(origin))
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      setIcon(captured.icon.url)
      const domain = extractDomain(requestUrl)
      if (domain) await navApi.cacheFavicon(domain, captured.icon.url).catch((error) => console.warn('[inkstone] Navigation favicon cache write failed:', error))
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      if (manual) toast({ title: t('nav.link.icon_detected'), tone: 'success' })
    } catch (error) {
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      if (manual) toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      if (epoch === epochRef.current && sequence === iconRequestRef.current) setIconBusy(null)
    }
  }

  async function detectLogo() {
    if (!url.trim() || !normalizeLinkUrl(url)) return
    const epoch = epochRef.current
    const sequence = ++iconRequestRef.current
    const requestUrl = url.trim()
    setIconBusy('detect')
    try {
      const captured = await navApi.probeIcon(requestUrl)
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      setIcon(captured.icon.url)
      const domain = extractDomain(requestUrl)
      if (domain) await navApi.cacheFavicon(domain, captured.icon.url).catch((error) => console.warn('[inkstone] Navigation favicon cache write failed:', error))
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      toast({ title: t('nav.link.icon_detected'), tone: 'success' })
    } catch (error) {
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      if (epoch === epochRef.current && sequence === iconRequestRef.current) setIconBusy(null)
    }
  }

  async function upload(file: File | null) {
    if (!file) return
    const epoch = epochRef.current
    const sequence = ++iconRequestRef.current
    setIconBusy('upload')
    try {
      const result = await navApi.uploadIcon(file)
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      setIcon(result.icon.url)
      toast({ title: t('nav.link.icon_uploaded'), tone: 'success' })
    } catch (error) {
      if (epoch !== epochRef.current || sequence !== iconRequestRef.current) return
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      if (epoch === epochRef.current && sequence === iconRequestRef.current) {
        setIconBusy(null)
        if (fileRef.current) fileRef.current.value = ''
      }
    }
  }

  async function aiFill() {
    if (!title.trim() || !url.trim()) return
    const epoch = epochRef.current
    const sequence = ++aiRequestRef.current
    const request = { title: title.trim(), url: url.trim() }
    setAiBusy(true)
    try {
      const result = await navApi.aiSuggest(request)
      if (epoch !== epochRef.current || sequence !== aiRequestRef.current) return
      if (result.description) setDescription(result.description)
      if (result.categoryId) setCategoryId(result.categoryId)
    } catch (error) {
      if (epoch !== epochRef.current || sequence !== aiRequestRef.current) return
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      if (epoch === epochRef.current && sequence === aiRequestRef.current) setAiBusy(false)
    }
  }

  async function fetchMetadata(): Promise<void> {
    if (!url.trim() || metadataBusy) return
    const epoch = epochRef.current
    const sequence = ++metadataRequestRef.current
    setMetadataBusy(true)
    try {
      const result = await navApi.fetchMetadata(url.trim())
      if (epoch !== epochRef.current || sequence !== metadataRequestRef.current) return
      if (result.title) setTitle(result.title.slice(0, NAV_LIMITS.title))
      if (result.description) setDescription(result.description.slice(0, NAV_LIMITS.description))
      if (result.icon) {
        try {
          const captured = await navApi.captureIcon(result.icon)
          if (epoch !== epochRef.current || sequence !== metadataRequestRef.current) return
          setIcon(captured.icon.url)
          setIconBroken(false)
        } catch (error) {
          console.warn('[inkstone] Metadata icon capture failed:', error)
        }
      }
      toast({ title: t('nav.link.metadata_done'), tone: 'success' })
    } catch (error) {
      if (epoch === epochRef.current && sequence === metadataRequestRef.current) toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      if (epoch === epochRef.current && sequence === metadataRequestRef.current) setMetadataBusy(false)
    }
  }

  const iconPreview = icon.trim()
  return (
    <Modal open={open} onClose={closeEditor} className="nav-surface" title={link ? t('nav.link.edit_title') : t('nav.link.add_title')} width={560}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={pinned ? 'primary' : 'secondary'} icon={<Pin size={13} />} onClick={() => setPinned(!pinned)}>
            {t('nav.pin')}
          </Button>
          {!link && (
            <Checkbox checked={batchMode} onChange={(checked) => setBatchMode(checked)} label={t('nav.link.batch_keep_open')} />
          )}
          {link && (
            <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => void remove()}>
              {t('nav.delete')}
            </Button>
          )}
        </div>
        <Field label={t('nav.link.title')}>
          <Input value={title} onChange={(event) => setTitle(event.target.value)} data-autofocus placeholder="Example" />
        </Field>
        <Field label={t('nav.link.url')}>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input value={url} onChange={(event) => updateUrl(event.target.value)} placeholder="https://example.com" className="w-full min-w-0 sm:flex-1" />
            <Button size="sm" variant="secondary" icon={metadataBusy ? <Loader2 size={13} className="animate-spin" /> : <Globe2 size={13} />} onClick={() => void fetchMetadata()} disabled={!url.trim() || metadataBusy} className="self-end sm:self-auto">
              {t('nav.link.metadata_fetch')}
            </Button>
          </div>
        </Field>
        <Field
          label={t('nav.link.icon')}
          hint={iconBroken && iconPreview ? <span role="status">{t('nav.link.icon_broken')}</span> : undefined}
        >
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
            <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              {iconPreview && !iconBroken ? (
                <img src={iconPreview} alt="" className="size-full object-contain" referrerPolicy="no-referrer" onError={() => setIconBroken(true)} />
              ) : (
                <span className="flex size-full items-center justify-center bg-[var(--bg-hover)] text-[length:var(--text-11)] font-semibold text-[var(--text-secondary)]">{initialFor(title, url)}</span>
              )}
            </div>
            <Input value={icon} onChange={(event) => { setIcon(event.target.value); setIconBroken(false) }} placeholder="https://example.com/icon.png" className="w-full min-w-0" />
            <div className="col-span-3 flex justify-end gap-1 sm:col-span-1">
              <IconButton label={t('nav.link.icon_fetch')} onClick={() => void fetchIcon(true)} disabled={!url.trim() || iconBusy !== null}>
                {iconBusy === 'fetch' ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}
              </IconButton>
              <IconButton label={t('nav.link.icon_detect')} onClick={() => void detectLogo()} disabled={!url.trim() || iconBusy !== null}>
                {iconBusy === 'detect' ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
              </IconButton>
              <IconButton label={t('nav.link.icon_upload')} onClick={() => fileRef.current?.click()} disabled={iconBusy !== null}>
                {iconBusy === 'upload' ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
              </IconButton>
              {icon && <IconButton label={t('nav.link.icon_clear')} onClick={() => setIcon('')}><X size={14} /></IconButton>}
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/x-icon" className="hidden" onChange={(event) => void upload(event.target.files?.[0] ?? null)} />
          </div>
          <Checkbox checked={autoFetch} onChange={setAutoFetch} label={t('nav.link.auto_icon')} />
        </Field>
        {title.trim() && url.trim() && aiAvailable && (
          <div className="flex justify-end">
            <Button size="sm" variant="ghost" icon={aiBusy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} onClick={() => void aiFill()} disabled={aiBusy}>
              {aiBusy ? t('nav.link.ai_filling') : t('nav.link.ai_fill')}
            </Button>
          </div>
        )}
        <Field label={t('nav.link.description')}>
          <Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} placeholder={t('nav.no_description')} />
        </Field>
        <Field label={t('nav.link.tags')} hint={t('nav.link.tags_hint')}>
          <Input value={tagText} onChange={(event) => setTagText(event.target.value)} placeholder={t('nav.link.tags_placeholder')} />
        </Field>
        <Field label={t('nav.link.category')}>
          <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
            {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={closeEditor}>{t('nav.cancel')}</Button>
          <Button onClick={() => void save()} loading={saving} disabled={!title.trim() || !url.trim()}>{t('nav.save')}</Button>
        </div>
      </div>
    </Modal>
  )
}
