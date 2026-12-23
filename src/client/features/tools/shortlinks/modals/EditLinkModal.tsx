import { useEffect, useState } from 'react'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { Checkbox, Field, Input, Select, Textarea } from '../../../../components/form'
import { DatePicker } from '../../../../components/date-picker'
import { buildRoutingRules, routingCountriesToText } from '@shared/tools/shortlinks/routing'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import { useShortlinksStore } from '../store'
import { shortlinksApi } from '../api'
import { NON_CREDENTIAL_AUTOCOMPLETE } from '../../../../lib/autocomplete'

function toLocalDateTimeInput(ts: number | null): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function EditLinkModal() {
  const open = useShortlinksStore((s) => s.editModalOpen)
  const link = useShortlinksStore((s) => s.editingLink)
  const closeEditModal = useShortlinksStore((s) => s.closeEditModal)
  const fetchLinks = useShortlinksStore((s) => s.fetchLinks)
  const refreshActiveLink = useShortlinksStore((s) => s.refreshActiveLink)

  const [url, setUrl] = useState('')
  const [label, setLabel] = useState('')
  const [tags, setTags] = useState('')
  const [password, setPassword] = useState('')
  const [removePassword, setRemovePassword] = useState(false)
  const [expiresAt, setExpiresAt] = useState('')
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

  useEffect(() => {
    if (link) {
      setUrl(link.url)
      setLabel(link.label || '')
      setTags((link.tags || []).join(', '))
      setPassword('')
      setRemovePassword(false)
      setUnsafe(Boolean(link.unsafe))
      setRedirectWithQuery(Boolean(link.redirect_with_query))
      setRedirectStatus(link.routing_rules?.status ? String(link.routing_rules.status) : '')
      setMobileTarget(link.routing_rules?.devices?.mobile ?? '')
      setTabletTarget(link.routing_rules?.devices?.tablet ?? '')
      setDesktopTarget(link.routing_rules?.devices?.desktop ?? '')
      setCountryTargets(routingCountriesToText(link.routing_rules?.countries))
      setOgTitle(link.og_preview?.title ?? '')
      setOgDescription(link.og_preview?.description ?? '')
      setOgImage(link.og_preview?.image ?? '')
      setExpiresAt(toLocalDateTimeInput(link.expires_at))
    }
  }, [link])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!link) return
    const trimmedUrl = url.trim()
    if (!trimmedUrl) return

    const originalExpires = toLocalDateTimeInput(link.expires_at)
    const expiresChanged = expiresAt !== originalExpires
    let expTs: number | null = null
    if (expiresChanged && expiresAt) {
      const parsed = Date.parse(expiresAt)
      if (Number.isNaN(parsed) || parsed <= Date.now()) {
        useUiStore.getState().toast(t('tools.shortlinks.modal.invalid_expiry'), 'error')
        return
      }
      expTs = Math.floor(parsed / 1000)
    }

    const passwordValue = removePassword
      ? null
      : password.trim()
        ? password.trim()
        : undefined

    setSubmitting(true)
    try {
      const payload: Parameters<typeof shortlinksApi.updateLink>[1] = {
        url: trimmedUrl,
        label: label.trim() ? label.trim() : null,
        tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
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
      }
      if (passwordValue !== undefined) payload.password = passwordValue
      if (expiresChanged) payload.expires_at = expTs

      await shortlinksApi.updateLink(link.id, payload)

      useUiStore.getState().toast(t('tools.shortlinks.modal.edit_success'), 'success')
      closeEditModal()
      void fetchLinks()
      void refreshActiveLink()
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
      onClose={closeEditModal}
      title={t('tools.shortlinks.modal.edit_title')}
      width={520}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={closeEditModal} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            disabled={submitting || !url.trim()}
          >
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4 py-2">
        <Field label={t('tools.shortlinks.modal.url_label')} required>
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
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

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field
            label={t('tools.shortlinks.modal.password_label')}
            hint={link?.password_protected ? t('tools.shortlinks.modal.password_keep_hint') : undefined}
          >
            <Input
              type="password"
              autoComplete={NON_CREDENTIAL_AUTOCOMPLETE}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={removePassword}
              placeholder={link?.password_protected ? `•••••••• (${t('tools.shortlinks.links.password_protected')})` : t('tools.shortlinks.modal.password_placeholder')}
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

        {link?.password_protected ? (
          <Checkbox
            checked={removePassword}
            onChange={(next) => {
              setRemovePassword(next)
              if (next) setPassword('')
            }}
            label={t('tools.shortlinks.modal.remove_password')}
          />
        ) : null}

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