import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ArrowDown, ArrowUp, Plus, Save, Trash2, Zap } from 'lucide-react'
import type { CustomResolverProfile } from '@shared/music/model'
import { Button, IconButton } from '../../../components/primitives'
import { Input, Select, Switch } from '../../../components/form'
import { useSession } from '../../../store/session'
import { musicApi } from '../api'
import { useMusicSettings } from '../store/settings'
import { musicText } from './labels'

export type CustomProfileErrorCode = 'limit' | 'name' | 'id' | 'duplicate' | 'url' | 'timeout' | 'json' | null

const MAX_PROFILES = 20
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const MIN_TIMEOUT_MS = 3_000
const MAX_TIMEOUT_MS = 15_000

export function validateCustomProfiles(profiles: readonly CustomResolverProfile[]): CustomProfileErrorCode {
  if (profiles.length > MAX_PROFILES) return 'limit'
  const ids = new Set<string>()
  for (const profile of profiles) {
    if (!profile.name.trim()) return 'name'
    if (!ID_PATTERN.test(profile.id)) return 'id'
    if (ids.has(profile.id)) return 'duplicate'
    ids.add(profile.id)
    if (!/^https?:\/\//i.test(profile.urlTemplate.trim())) return 'url'
    const timeout = profile.timeoutMs ?? 10_000
    if (!Number.isFinite(timeout) || timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS) return 'timeout'
    if (profile.paramsTemplate && profile.paramsTemplate.trim()) {
      try {
        JSON.parse(profile.paramsTemplate)
      } catch {
        return 'json'
      }
    }
  }
  return null
}

function errorText(code: CustomProfileErrorCode): string {
  switch (code) {
    case 'limit': return musicText('music.custom.error_limit')
    case 'name': return musicText('music.custom.error_name')
    case 'id': return musicText('music.custom.error_id')
    case 'duplicate': return musicText('music.custom.error_duplicate')
    case 'url': return musicText('music.custom.error_url')
    case 'timeout': return musicText('music.custom.error_timeout')
    case 'json': return musicText('music.custom.error_json')
    default: return ''
  }
}

function blankProfile(index: number): CustomResolverProfile {
  return {
    id: 'profile-' + (index + 1),
    name: '',
    enabled: true,
    platforms: [],
    urlTemplate: '',
    method: 'GET',
    urlPath: '',
    timeoutMs: 10_000,
  }
}

interface TestState {
  pending: boolean
  text: string
}

export function CustomResolverPanel(): ReactElement {
  const isOwner = useSession((state) => (state.user as { role?: string } | null)?.role === 'owner')
  const profiles = useMusicSettings((state) => state.server.customResolverProfiles ?? [])
  const serverLoaded = useMusicSettings((state) => state.serverLoaded)
  const saveServer = useMusicSettings((state) => state.saveServer)
  const legacyUrl = useMusicSettings((state) => state.server.customResolverUrl)
  const legacyMethod = useMusicSettings((state) => state.server.customResolverMethod)
  const legacyPath = useMusicSettings((state) => state.server.customResolverResponsePath)
  const profilesKey = JSON.stringify(profiles)
  const [drafts, setDrafts] = useState<CustomResolverProfile[]>(() => profiles.map((item) => ({ ...item })))
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [tests, setTests] = useState<Record<string, TestState>>({})

  useEffect(() => {
    if (!dirty) setDrafts(JSON.parse(profilesKey) as CustomResolverProfile[])
  }, [profilesKey, dirty])

  // A legacy single-resolver configuration is folded into the profile list once after load.
  const legacyNormalized = useRef(false)
  useEffect(() => {
    if (!serverLoaded || legacyNormalized.current) return
    legacyNormalized.current = true
    if (profiles.length > 0 || !legacyUrl.trim()) return
    setDirty(true)
    setDrafts([{
      ...blankProfile(0),
      id: 'legacy',
      name: 'Legacy',
      urlTemplate: legacyUrl,
      method: legacyMethod === 'POST' ? 'POST' : 'GET',
      urlPath: legacyPath,
    }])
  }, [serverLoaded, profiles.length, legacyUrl, legacyMethod, legacyPath])

  const update = (index: number, patch: Partial<CustomResolverProfile>): void => {
    setDirty(true)
    setError('')
    setDrafts((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const save = async (): Promise<void> => {
    const code = validateCustomProfiles(drafts)
    if (code) {
      setError(errorText(code))
      return
    }
    setError('')
    await saveServer({ customResolverProfiles: drafts })
    setDirty(false)
  }

  const runTest = async (profile: CustomResolverProfile): Promise<void> => {
    setTests((state) => ({ ...state, [profile.id]: { pending: true, text: '' } }))
    try {
      const result = await musicApi.testCustomResolver(profile, { title: profile.name || 'sample' })
      const text = result.ok
        ? musicText('music.custom.test_ok', { host: result.host || '', format: result.format || '', ms: result.elapsedMs })
        : musicText('music.custom.test_fail', { code: result.code || '', message: result.message || '' })
      setTests((state) => ({ ...state, [profile.id]: { pending: false, text } }))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setTests((state) => ({ ...state, [profile.id]: { pending: false, text: message } }))
    }
  }

  const moveDraft = (from: number, delta: number): void => {
    const to = from + delta
    if (to < 0 || to >= drafts.length) return
    const next = [...drafts]
    const [moved] = next.splice(from, 1)
    if (!moved) return
    next.splice(to, 0, moved)
    setDrafts(next)
  }

  return (
    <div className="flex flex-col gap-[var(--sp-3)]">
      <div>
        <h3 className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
          {musicText('music.custom.title')}
        </h3>
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {musicText('music.custom.description')}
        </p>
      </div>

      {!isOwner && (
        <>
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]" role="note">
            {musicText('music.custom.owner_only_note')}
          </p>
          {drafts.length === 0 ? (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.custom.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-[var(--sp-2)]">
              {drafts.map((profile) => (
                <li key={profile.id} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-[var(--sp-2)] text-[length:var(--text-12)]">
                  <div className="flex items-center justify-between font-medium text-[var(--text-primary)]">
                    <span>{profile.name}</span>
                    <span>{profile.enabled ? musicText('music.custom.enabled') : musicText('music.custom.disabled')}</span>
                  </div>
                  <div className="mt-1 break-all text-[var(--text-secondary)]">{profile.method} {profile.urlTemplate}</div>
                  <div className="text-[var(--text-tertiary)]">{profile.platforms.join(', ') || musicText('music.custom.all_platforms')}</div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {isOwner && (
        <>
          <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{musicText('music.custom.priority_hint')}</p>
          {drafts.map((profile, index) => {
            const test = tests[profile.id]
            return (
              <div key={index} className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-3)]">
                <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
                  <div className="flex items-center gap-[var(--sp-2)] text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
                    <span>{musicText('music.custom.profile_index', { index: index + 1 })}</span>
                    <span>{profile.enabled ? musicText('music.custom.enabled') : musicText('music.custom.disabled')}</span>
                  </div>
                  <div className="flex items-center gap-[var(--sp-1)]">
                    <IconButton size="xs" label={musicText('music.custom.move_up')} disabled={index === 0} onClick={() => moveDraft(index, -1)}>
                      <ArrowUp size={13} />
                    </IconButton>
                    <IconButton size="xs" label={musicText('music.custom.move_down')} disabled={index === drafts.length - 1} onClick={() => moveDraft(index, 1)}>
                      <ArrowDown size={13} />
                    </IconButton>
                    <Switch checked={profile.enabled} onChange={(enabled) => update(index, { enabled })} label={musicText('music.custom.enabled')} />
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-[var(--sp-2)] sm:grid-cols-2">
                  <Input value={profile.name} aria-label={musicText('music.custom.field_name')} placeholder={musicText('music.custom.field_name')} onChange={(event) => update(index, { name: event.target.value })} />
                  <Input value={profile.id} aria-label={musicText('music.custom.field_id')} placeholder={musicText('music.custom.field_id')} onChange={(event) => update(index, { id: event.target.value })} />
                </div>
                <Input value={profile.platforms.join(', ')} aria-label={musicText('music.custom.field_platforms')} placeholder={musicText('music.custom.field_platforms')} onChange={(event) => update(index, { platforms: event.target.value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean) })} />
                <Input value={profile.urlTemplate} aria-label={musicText('music.custom.field_url')} placeholder="https://resolver.example.test/audio?id={id}" onChange={(event) => update(index, { urlTemplate: event.target.value })} />
                <div className="grid grid-cols-1 gap-[var(--sp-2)] sm:grid-cols-3">
                  <Select value={profile.method} aria-label={musicText('music.custom.field_method')} onChange={(event) => update(index, { method: event.target.value === 'POST' ? 'POST' : 'GET' })}>
                    <option value="GET">{musicText('music.custom.http_get')}</option>
                    <option value="POST">{musicText('music.custom.http_post')}</option>
                  </Select>
                  <Input value={profile.urlPath} aria-label={musicText('music.custom.field_url_path')} placeholder="data.url" onChange={(event) => update(index, { urlPath: event.target.value })} />
                  <Input type="number" min={MIN_TIMEOUT_MS} max={MAX_TIMEOUT_MS} value={String(profile.timeoutMs ?? 10_000)} aria-label={musicText('music.custom.field_timeout')} onChange={(event) => update(index, { timeoutMs: Number(event.target.value) })} />
                </div>
                <Input value={profile.formatPath ?? ''} aria-label={musicText('music.custom.field_format_path')} placeholder="data.format" onChange={(event) => update(index, { formatPath: event.target.value })} />
                <Input value={profile.paramsTemplate ?? ''} aria-label={musicText('music.custom.field_params')} placeholder={musicText('music.custom.params_example')} onChange={(event) => update(index, { paramsTemplate: event.target.value })} />
                <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
                  <Button size="sm" variant="secondary" icon={<Zap size={14} />} loading={Boolean(test?.pending)} disabled={!profile.urlTemplate.trim()} onClick={() => void runTest(profile)}>
                    {musicText('music.custom.test')}
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => {
                    setDirty(true)
                    setDrafts((current) => current.filter((_, i) => i !== index))
                  }}>
                    {musicText('music.custom.remove')}
                  </Button>
                </div>
                {test?.text && <p className="text-[length:var(--text-11)] text-[var(--text-secondary)]" role="status">{test.text}</p>}
              </div>
            )
          })}
          <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
            <Button size="sm" variant="secondary" icon={<Plus size={14} />} disabled={drafts.length >= MAX_PROFILES} onClick={() => {
              setDirty(true)
              setDrafts((current) => [...current, blankProfile(current.length)])
            }}>
              {musicText('music.custom.add')}
            </Button>
            <Button size="sm" icon={<Save size={14} />} disabled={!serverLoaded} onClick={() => void save()}>
              {musicText('music.custom.save')}
            </Button>
          </div>
          {error && <p className="text-[length:var(--text-12)] text-[var(--danger)]" role="alert">{error}</p>}
        </>
      )}
    </div>
  )
}
