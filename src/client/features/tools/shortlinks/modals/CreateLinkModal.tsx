import { useState } from 'react'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { Checkbox, Field, Input, Select, Textarea } from '../../../../components/form'
import { DatePicker } from '../../../../components/date-picker'
import { buildRoutingRules } from '@shared/tools/shortlinks/routing'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import { useShortlinksStore } from '../store'
import { shortlinksApi } from '../api'
import { createShortlinkSafely } from '../create-link'
import { NON_CREDENTIAL_AUTOCOMPLETE } from '../../../../lib/autocomplete'

export function CreateLinkModal() {
  const open = useShortlinksStore((s) => s.createModalOpen)
  const setOpen = useShortlinksStore((s) => s.setCreateModalOpen)
  const bundles = useShortlinksStore((s) => s.bundles)
  const fetchLinks = useShortlinksStore((s) => s.fetchLinks)
  const fetchDashboard = useShortlinksStore((s) => s.fetchDashboard)

  const [url, setUrl] = useState('')
  const [label, setLabel] = useState('')
  const [tags, setTags] = useState('')
  const [customSlug, setCustomSlug] = useState('')
  const [password, setPassword] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [bundleId, setBundleId] = useState<number | ''>('')
  const [unsafe, setUnsafe] = useState(false)
  const [redirectWithQuery, setRedirectWithQuery] = useState(false)
  const [redirectStatus, setRedirectStatus] = useState('')
  const [mobileTarget, setMobileTarget] = useState('')
  const [tabletTarget, setTabletTarget] = useState('')
  const [desktopTarget, setDesktopTarget] = useState('')
  const [countryTargets, setCountryTargets] = useState('')
  const [ogTitle, setOgTitle] = useState('')
  const [ogDescription, setOgDescription] = useState('')
  const [ogImage, setOgImage] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleClose = () => {
    setUrl('')
    setLabel('')
    setTags('')
    setCustomSlug('')
    setPassword('')
    setExpiresAt('')
    setBundleId('')
    setUnsafe(false)
    setRedirectWithQuery(false)
    setRedirectStatus('')
    setMobileTarget('')
    setTabletTarget('')
    setDesktopTarget('')
    setCountryTargets('')
    setOgTitle('')
    setOgDescription('')
    setOgImage('')
    setOpen(false)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedUrl = url.trim()
    if (!trimmedUrl) return

    if (expiresAt) {
      const parsed = Date.parse(expiresAt)
      if (Number.isNaN(parsed) || parsed <= Date.now()) {
        useUiStore.getState().toast(t('tools.shortlinks.modal.invalid_expiry'), 'error')
        return
      }
    }

    setSubmitting(true)
    try {
      const parsed = expiresAt ? Date.parse(expiresAt) : NaN
      const expTs = !Number.isNaN(parsed) && parsed > 0 ? Math.floor(parsed / 1000) : null
      const link = await createShortlinkSafely({
        url: trimmedUrl,
        label: label.trim() || undefined,
        custom_slug: customSlug.trim() || undefined,
        tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
        password: password.trim() || undefined,
        expires_at: expTs,
        unsafe,
        redirect_with_query: redirectWithQuery,
        routing_rules: buildRoutingRules({
          status: redirectStatus,
          mobile: mobileTarget,
          tablet: tabletTarget,
          desktop: desktopTarget,
          countries: countryTargets,
        }),
        og_preview:
          ogTitle.trim() || ogDescription.trim() || ogImage.trim()
            ? {
              title: ogTitle.trim() || undefined,
              description: ogDescription.trim() || undefined,
              image: ogImage.trim() || undefined,
            }
            : null,
      })
      if (!link) return

      if (bundleId && typeof bundleId === 'number') {
        try {
          await shortlinksApi.addLinksToBundle(bundleId, [link.id])
        } catch (err) {
          // Best-effort addition of newly created shortlink into bundle
          console.warn('[shortlinks] bundle membership failed after create', err instanceof Error ? err.message : String(err))
        }
      }

      useUiStore.getState().toast(t('tools.shortlinks.links.created'), 'success')
      handleClose()
      void fetchLinks()
      void fetchDashboard()
    } catch (err) {
      useUiStore.getState().toast((err as Error).message, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open={open}
      dismissible={!submitting}
      onClose={handleClose}
      title={t('tools.shortlinks.modal.create_title')}
      width={520}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={handleClose} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={handleSubmit} disabled={submitting || !url.trim()}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4 py-2">
        <Field label={t('tools.shortlinks.modal.url_label')} hint={t('tools.shortlinks.modal.url_help')} required>
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t('tools.shortlinks.modal.url_placeholder')}
            required
            autoFocus
          />
        </Field>

        <Field label={t('tools.shortlinks.modal.label_label')}>
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t('tools.shortlinks.modal.label_placeholder')}
          />
        </Field>

        <Field label={t('tools.shortlinks.modal.tags_label')}>
          <Input
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder={t('tools.shortlinks.modal.tags_placeholder')}
          />
        </Field>

        <Field label={t('tools.shortlinks.modal.custom_slug_label')}>
          <Input
            value={customSlug}
            onChange={(e) => setCustomSlug(e.target.value)}
            placeholder={t('tools.shortlinks.modal.custom_slug_placeholder')}
          />
        </Field>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label={t('tools.shortlinks.modal.password_label')}>
            <Input
              type="password"
              autoComplete={NON_CREDENTIAL_AUTOCOMPLETE}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('tools.shortlinks.modal.password_placeholder')}
            />
          </Field>

          <div className="space-y-1.5">
            <div className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {t('tools.shortlinks.modal.expires_label')}
            </div>
            <DatePicker
              withTime
              label={t('tools.shortlinks.modal.expires_label')}
              value={expiresAt}
              onChange={setExpiresAt}
              placeholder={t('tools.shortlinks.modal.expires_placeholder')}
            />
          </div>
        </div>

        {bundles.length > 0 && (
          <Field label={t('tools.shortlinks.modal.bundle_label')}>
            <Select
              aria-label={t('tools.shortlinks.modal.bundle_label')}
              value={bundleId}
              onChange={(e) => setBundleId(e.target.value ? Number(e.target.value) : '')}
              className="h-9"
            >
              <option value="">{t('tools.shortlinks.modal.bundle_none')}</option>
              {bundles.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {t('tools.shortlinks.modal.unsafe_label')}
            </div>
            <Checkbox
              checked={unsafe}
              onChange={setUnsafe}
              label={t('tools.shortlinks.modal.unsafe_desc')}
            />
          </div>
          <div className="space-y-1.5">
            <div className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {t('tools.shortlinks.modal.redirect_query_label')}
            </div>
            <Checkbox
              checked={redirectWithQuery}
              onChange={setRedirectWithQuery}
              label={t('tools.shortlinks.modal.redirect_query_desc')}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('tools.shortlinks.modal.redirect_status_label')}>
            <Select
              aria-label={t('tools.shortlinks.modal.redirect_status_label')}
              value={redirectStatus}
              onChange={(e) => setRedirectStatus(e.target.value)}
              className="h-9"
            >
              <option value="">{t('tools.shortlinks.modal.redirect_status_default')}</option>
              <option value="302">{t('tools.shortlinks.modal.redirect_status_302')}</option>
              <option value="301">{t('tools.shortlinks.modal.redirect_status_301')}</option>
            </Select>
          </Field>
          <Field label={t('tools.shortlinks.modal.mobile_target_label')}>
            <Input
              value={mobileTarget}
              onChange={(e) => setMobileTarget(e.target.value)}
              placeholder={t('tools.shortlinks.modal.mobile_target_placeholder')}
            />
          </Field>
          <Field label={t('tools.shortlinks.modal.tablet_target_label')}>
            <Input
              value={tabletTarget}
              onChange={(e) => setTabletTarget(e.target.value)}
              placeholder={t('tools.shortlinks.modal.tablet_target_placeholder')}
            />
          </Field>
          <Field label={t('tools.shortlinks.modal.desktop_target_label')}>
            <Input
              value={desktopTarget}
              onChange={(e) => setDesktopTarget(e.target.value)}
              placeholder={t('tools.shortlinks.modal.desktop_target_placeholder')}
            />
          </Field>
        </div>

        <Field label={t('tools.shortlinks.modal.country_targets_label')}>
          <Textarea
            value={countryTargets}
            onChange={(e) => setCountryTargets(e.target.value)}
            placeholder={t('tools.shortlinks.modal.country_targets_placeholder')}
            rows={3}
          />
        </Field>

        <div className="space-y-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
          <div className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.shortlinks.modal.og_label')}
          </div>
          <Input
            value={ogTitle}
            onChange={(e) => setOgTitle(e.target.value)}
            placeholder={t('tools.shortlinks.modal.og_title_placeholder')}
            aria-label={t('tools.shortlinks.modal.og_title_placeholder')}
            maxLength={120}
          />
          <Textarea
            value={ogDescription}
            onChange={(e) => setOgDescription(e.target.value)}
            placeholder={t('tools.shortlinks.modal.og_description_placeholder')}
            aria-label={t('tools.shortlinks.modal.og_description_placeholder')}
            maxLength={200}
            rows={2}
          />
          <Input
            value={ogImage}
            onChange={(e) => setOgImage(e.target.value)}
            placeholder={t('tools.shortlinks.modal.og_image_placeholder')}
            aria-label={t('tools.shortlinks.modal.og_image_placeholder')}
          />
        </div>
      </form>
    </Modal>
  )
}