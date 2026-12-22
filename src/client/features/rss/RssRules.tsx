import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../components/primitives'
import { Input, Select, Switch } from '../../components/form'
import { t } from '../../lib/i18n'
import { api } from '../../lib/api'
import { useSession } from '../../store/session'
import { useRss } from './store'

interface Rule {
  id: string
  feedId: string
  keyword: string
  enabled: boolean
  createdAt: number
}

export function RssRules(): ReactElement {
  const [rules, setRules] = useState<Rule[]>([])
  const [keyword, setKeyword] = useState('')
  const [feedId, setFeedId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const feeds = useRss(state => state.library.feeds)
  const refreshOff = useSession(state => state.settings.rss.refreshIntervalMinutes === 0)

  useEffect(() => {
    void api.rss.rules().then(result => setRules(result.rules)).catch((cause: unknown) => {
      console.warn('[inkstone] RSS rules could not be loaded', cause)
      setError(t('rss.rules.load_failed'))
    }).finally(() => setLoading(false))
  }, [])

  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const term = keyword.trim()
    if (!term || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await api.rss.addRule(term, feedId)
      setRules(current => [result.rule, ...current])
      setKeyword('')
    }
    catch (cause) {
      console.warn('[inkstone] RSS rule could not be created', cause)
      setError(t('rss.rules.save_failed'))
    }
    finally { setBusy(false) }
  }

  const toggle = async (id: string, enabled: boolean): Promise<void> => {
    setError('')
    setBusyId(id)
    try {
      const result = await api.rss.updateRule(id, enabled)
      setRules(current => current.map(rule => (rule.id === id ? result.rule : rule)))
    }
    catch (cause) {
      console.warn('[inkstone] RSS rule could not be updated', cause)
      setError(t('rss.rules.save_failed'))
    }
    finally { setBusyId('') }
  }

  const remove = async (id: string): Promise<void> => {
    setError('')
    try {
      await api.rss.deleteRule(id)
      setRules(current => current.filter(rule => rule.id !== id))
    }
    catch (cause) {
      console.warn('[inkstone] RSS rule could not be deleted', cause)
      setError(t('rss.rules.save_failed'))
    }
  }

  return (
    <section>
      <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('rss.rules.title')}</h3>
      <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('rss.rules.desc')}</p>
      {refreshOff && (
        <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('rss.rules.cloud_hint')}</p>
      )}
      <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={event => void add(event)}>
        <Input className="min-w-0 flex-1" value={keyword} onChange={event => setKeyword(event.target.value.slice(0, 80))} placeholder={t('rss.rules.placeholder')} aria-label={t('rss.rules.placeholder')} />
        <Select wrapperClassName="w-36 shrink-0" density="sm" value={feedId} aria-label={t('rss.rules.source')} onChange={event => setFeedId(event.target.value)}>
          <option value="">{t('rss.rules.all_feeds')}</option>
          {feeds.map(feed => <option key={feed.id} value={feed.id}>{feed.title || feed.url}</option>)}
        </Select>
        <Button type="submit" size="sm" loading={busy} disabled={!keyword.trim()}>{t('rss.rules.add')}</Button>
      </form>
      {error && <p role="alert" className="mt-2 text-[length:var(--text-11-5)] text-[var(--danger)]">{error}</p>}
      {loading ? (
        <p className="mt-3 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('common.loading')}</p>
      ) : rules.length ? (
        <ul className="mt-3 space-y-1">
          {rules.map(rule => (
            <li key={rule.id} className="flex items-center gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-2 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">{rule.keyword}</p>
                <p className="truncate text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                  {rule.feedId ? feeds.find(feed => feed.id === rule.feedId)?.title || t('rss.rules.all_feeds') : t('rss.rules.all_feeds')}
                </p>
              </div>
              <Switch checked={rule.enabled} disabled={busyId === rule.id} onChange={next => void toggle(rule.id, next)} label={t('rss.rules.toggle', { keyword: rule.keyword })} />
              <IconButton label={t('rss.rules.delete', { keyword: rule.keyword })} size="xs" onClick={() => void remove(rule.id)}>
                <Trash2 size={13} />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('rss.rules.empty')}</p>
      )}
    </section>
  )
}