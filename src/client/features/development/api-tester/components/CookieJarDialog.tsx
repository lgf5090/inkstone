import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import type { CookieRecord, CookieSameSite } from '@shared/development/api-tester/types'
import { Modal, confirm } from '../../../../components/overlay'
import { Button, IconButton } from '../../../../components/primitives'
import { Checkbox, Input, Select } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { useApiTesterStore } from '../store'

const SAME_SITE_OPTIONS: CookieSameSite[] = ['Lax', 'Strict', 'None']

/**
 * The jar, with the rows the relay learned and the ones the user adds by hand.
 *
 * `SameSite` is shown because a browser would act on it even though this jar cannot: it has no page of
 * its own, so it always sends what an API client would rather than what a document would.
 */
export function CookieJarDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const cookies = useApiTesterStore((s) => s.state.cookies ?? [])
  const patchState = useApiTesterStore((s) => s.patchState)
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [domain, setDomain] = useState('')
  const [path, setPath] = useState('/')
  const [sameSite, setSameSite] = useState<CookieSameSite>('Lax')
  const [secure, setSecure] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setValue('')
    setDomain('')
    setPath('/')
    setSameSite('Lax')
    setSecure(false)
  }, [open])

  const remove = (id: string) => {
    patchState((state) => ({ ...state, cookies: (state.cookies ?? []).filter((cookie) => cookie.id !== id) }))
  }

  const clear = async () => {
    const ok = await confirm({
      title: t('development.apitester.clear_cookies'),
      description: t('development.apitester.clear_cookies_confirm'),
      tone: 'danger',
      confirmLabel: t('common.clear'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok) return
    patchState((state) => ({ ...state, cookies: [] }))
  }

  const add = () => {
    const trimmedName = name.trim()
    const trimmedDomain = domain.trim().replace(/^\./, '').toLowerCase()
    if (!trimmedName || !trimmedDomain) {
      useUi.getState().toast({ title: t('development.apitester.cookie_add_invalid'), tone: 'danger' })
      return
    }
    const record: CookieRecord = {
      id: newApiTesterId(),
      name: trimmedName,
      value,
      domain: trimmedDomain,
      path: path.trim() || '/',
      secure: secure ? true : undefined,
      sameSite,
      updatedAt: Date.now(),
    }
    patchState((state) => ({
      ...state,
      cookies: [
        ...(state.cookies ?? []).filter((cookie) => !(cookie.name === record.name && cookie.domain === record.domain && cookie.path === record.path)),
        record,
      ],
    }))
    setName('')
    setValue('')
  }

  return (
    <Modal open={open} onClose={onClose} title={t('development.apitester.cookies_title')} description={t('development.apitester.cookies_desc')} width={720}>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('development.apitester.cookie_name')}
            aria-label={t('development.apitester.cookie_name')}
            density="sm"
            className="w-32 text-[length:var(--text-11)]"
          />
          <Input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={t('development.apitester.cookie_value')}
            aria-label={t('development.apitester.cookie_value')}
            density="sm"
            className="min-w-32 flex-1 text-[length:var(--text-11)]"
          />
          <Input
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
            placeholder={t('development.apitester.cookie_domain')}
            aria-label={t('development.apitester.cookie_domain')}
            density="sm"
            className="w-40 text-[length:var(--text-11)]"
          />
          <Input
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder={t('development.apitester.cookie_path')}
            aria-label={t('development.apitester.cookie_path')}
            density="sm"
            className="w-20 text-[length:var(--text-11)]"
          />
          <Select
            aria-label={t('development.apitester.cookie_same_site')}
            value={sameSite}
            onChange={(event) => setSameSite(event.target.value as CookieSameSite)}
            density="sm"
            className="w-24 text-[length:var(--text-11)]"
          >
            {SAME_SITE_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
          </Select>
          <Checkbox checked={secure} onChange={setSecure} label={t('development.apitester.cookie_secure')} className="text-[length:var(--text-11)]" />
          <Button size="sm" className="gap-1" disabled={!name.trim() || !domain.trim()} onClick={add}>
            <Plus size={13} /> {t('development.apitester.cookie_add')}
          </Button>
          <Button size="sm" variant="ghost" className="gap-1 text-[var(--danger)]" disabled={cookies.length === 0} onClick={() => void clear()}>
            <Trash2 size={13} /> {t('development.apitester.clear_cookies')}
          </Button>
        </div>
        {cookies.length === 0 ? (
          <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.apitester.cookie_jar_empty')}</p>
        ) : (
          <div className="max-h-[var(--overlay-body-max-h)] overflow-y-auto overscroll-contain">
            {cookies.map((cookie) => (
              <div key={cookie.id} className="flex items-center gap-2 border-b border-[var(--border-subtle)] py-1.5 text-[length:var(--text-11)]">
                <span className="min-w-0 flex-1 truncate font-mono">
                  <span className="text-[var(--text-secondary)]">{cookie.name}</span>
                  <span className="text-[var(--text-quaternary)]">=</span>
                  <span className="text-[var(--text-primary)]">{cookie.value}</span>
                </span>
                <span className="max-w-[200px] shrink-0 truncate font-mono text-[var(--text-tertiary)]" title={`${cookie.domain}${cookie.path}`}>
                  {cookie.domain}
                  {cookie.path}
                </span>
                <span className="w-16 shrink-0 text-center font-mono text-[var(--text-tertiary)]">
                  {cookie.sameSite ?? 'Lax'}
                  {cookie.secure ? ' · S' : ''}
                </span>
                <span className="w-36 shrink-0 text-right text-[var(--text-quaternary)]">
                  {cookie.expiresAt ? new Date(cookie.expiresAt).toLocaleString() : t('development.apitester.cookie_session')}
                </span>
                <IconButton label={t('development.apitester.delete')} size="sm" className="shrink-0 text-[var(--text-tertiary)] hover:text-[var(--danger)]" onClick={() => remove(cookie.id)}>
                  <Trash2 size={13} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
