/** Turso platform database token and database instance panel. */
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { DatabaseConnectionView, TursoPlatformAccessInput, TursoPlatformCreateResult, TursoPlatformDatabase, TursoPlatformOverview, TursoPlatformToken } from '@shared/development/database/types'
import { TURSO_PLATFORM_CAPABILITIES } from '@shared/development/database/types'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { createConnection, createTursoDatabase, createTursoDatabaseToken, createTursoPlatformToken, deleteTursoDatabase, describeError, listTursoPlatformTokens, revokeTursoPlatformToken, saveTursoPlatformCredentials, getTursoPlatformOverview } from './api'
export type TursoOperation = 'create' | 'branch' | 'pitr'

export function TursoPlatformPanel({
  editing,
  onConnected,
}: {
  editing: DatabaseConnectionView | null
  onConnected: (connection: DatabaseConnectionView) => void
}) {
  const [organization, setOrganization] = useState('')
  const [platformToken, setPlatformToken] = useState('')
  const [overview, setOverview] = useState<TursoPlatformOverview | null>(null)
  const [tokens, setTokens] = useState<TursoPlatformToken[]>([])
  const [operation, setOperation] = useState<TursoOperation>('create')
  const [sourceDatabaseName, setSourceDatabaseName] = useState('')
  const [databaseName, setDatabaseName] = useState('')
  const [group, setGroup] = useState('default')
  const [timestamp, setTimestamp] = useState('')
  const [tokenName, setTokenName] = useState('')
  const [tokenGroup, setTokenGroup] = useState('')
  const [tokenScopes, setTokenScopes] = useState('')
  const [created, setCreated] = useState<TursoPlatformCreateResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const requestSeq = useRef(0)
  const mounted = useRef(true)
  const capabilities = overview?.capabilities ?? TURSO_PLATFORM_CAPABILITIES
  const resolvedOrganization = organization.trim() || overview?.organization || ''

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      requestSeq.current += 1
    }
  }, [])

  const invalidate = () => {
    requestSeq.current += 1
    setBusy(null)
    setError(null)
    setOverview(null)
    setTokens([])
    setCreated(null)
    setStatus(null)
  }

  const access = (): TursoPlatformAccessInput => editing
    ? {
        connectionId: editing.id,
        ...(organization.trim() ? { organization: organization.trim() } : {}),
        ...(platformToken.trim() ? { platformToken: platformToken.trim() } : {}),
      }
    : { organization: organization.trim(), platformToken: platformToken.trim() }

  const run = async <T,>(
    key: string,
    action: (input: TursoPlatformAccessInput) => Promise<T>,
    apply: (value: T) => void,
  ) => {
    if (!editing && (!organization.trim() || !platformToken.trim())) {
      setError(t('development.database.platform.turso.org_token_required'))
      return
    }
    const request = ++requestSeq.current
    setBusy(key)
    setError(null)
    try {
      const value = await action(access())
      if (!mounted.current || request !== requestSeq.current) return
      apply(value)
    } catch (cause) {
      if (!mounted.current || request !== requestSeq.current) return
      setError(describeError(cause))
    } finally {
      if (mounted.current && request === requestSeq.current) setBusy(null)
    }
  }

  const loadOverview = () => {
    void run('overview', getTursoPlatformOverview, (value) => {
      setOverview(value)
      setCreated(null)
    })
  }

  const chooseOperation = (next: TursoOperation, source?: TursoPlatformDatabase) => {
    setOperation(next)
    setSourceDatabaseName(source?.name ?? '')
    setDatabaseName(source ? `${source.name}-${next === 'pitr' ? 'restored' : 'branch'}` : '')
    setGroup(source?.group || 'default')
    setTimestamp('')
    setCreated(null)
    setError(null)
    setStatus(null)
  }

  const createDatabase = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!databaseName.trim() || !group.trim()) {
      setError(t('development.database.platform.turso.create_fields_required'))
      return
    }
    if (operation !== 'create' && !sourceDatabaseName) {
      setError(t('development.database.platform.turso.source_required'))
      return
    }
    let isoTimestamp: string | undefined
    if (operation === 'pitr') {
      if (!timestamp || !Number.isFinite(Date.parse(timestamp)) || Date.parse(timestamp) > Date.now()) {
        setError(t('development.database.platform.turso.recovery_time_invalid'))
        return
      }
      isoTimestamp = new Date(timestamp).toISOString()
    }
    void run('create', (input) => createTursoDatabase({
      ...input,
      name: databaseName.trim(),
      group: group.trim(),
      ...(operation === 'create' ? {} : { sourceDatabaseName }),
      ...(isoTimestamp ? { timestamp: isoTimestamp } : {}),
    }), (value) => {
      setCreated(value)
      setOverview((current) => current ? {
        ...current,
        databases: [...current.databases.filter((entry) => entry.name !== value.database.name), value.database],
        quota: { ...current.quota, used: current.quota.used + 1 },
      } : current)
      setStatus(t('development.database.platform.turso.created', { name: value.database.name }))
    })
  }

  const removeDatabase = (database: TursoPlatformDatabase) => {
    void (async () => {
      const confirmed = await confirm({
        title: t('development.database.platform.turso.delete_title', { name: database.name }),
        description: t('development.database.platform.turso.delete_description'),
        confirmLabel: t('common.delete'),
        tone: 'danger',
      })
      if (!confirmed) return
      await run(`delete:${database.name}`, (input) => deleteTursoDatabase({
        ...input, name: database.name, confirmation: database.name, confirmProduction: true,
      }), () => {
        setOverview((current) => current ? {
          ...current,
          databases: current.databases.filter((entry) => entry.name !== database.name),
          quota: { ...current.quota, used: Math.max(0, current.quota.used - 1) },
        } : current)
        setCreated((current) => current?.database.name === database.name ? null : current)
        setStatus(t('development.database.platform.turso.deleted', { name: database.name }))
      })
    })()
  }

  const saveCredentials = () => {
    if (!editing || !organization.trim() || !platformToken.trim()) {
      setError(t('development.database.platform.turso.save_token_required'))
      return
    }
    void run('credentials', () => saveTursoPlatformCredentials(
      editing.id, organization.trim(), platformToken.trim(),
    ), () => {
      setPlatformToken('')
      setStatus(t('development.database.platform.turso.token_saved'))
    })
  }

  const loadTokens = () => {
    void run('tokens', listTursoPlatformTokens, setTokens)
  }

  const createPlatformToken = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editing || !resolvedOrganization || !tokenName.trim()) {
      setError(t('development.database.platform.turso.token_name_required'))
      return
    }
    const scopes = tokenScopes.split(/[\s,]+/).map((scope) => scope.trim()).filter(Boolean)
    if (tokenGroup.trim() && scopes.length === 0) {
      setError(t('development.database.platform.turso.token_scope_required'))
      return
    }
    const request = ++requestSeq.current
    setBusy('token-create')
    setError(null)
    let minted = false
    void (async () => {
      try {
        const result = await createTursoPlatformToken({
          ...access(),
          organization: resolvedOrganization,
          name: tokenName.trim(),
          ...(tokenGroup.trim() ? { group: tokenGroup.trim() } : {}),
          scopes,
        })
        minted = true
        if (!mounted.current || request !== requestSeq.current) return
        await saveTursoPlatformCredentials(editing.id, resolvedOrganization, result.token)
        if (!mounted.current || request !== requestSeq.current) return
        setTokens((current) => [result.tokenInfo, ...current.filter((entry) => entry.id !== result.tokenInfo.id)])
        setTokenName('')
        setStatus(t('development.database.platform.turso.token_created'))
      } catch (cause) {
        if (!mounted.current || request !== requestSeq.current) return
        const detail = describeError(cause)
        setError(minted
          ? `${detail} — ${t('development.database.platform.turso.token_save_failed')}`
          : detail)
      } finally {
        if (mounted.current && request === requestSeq.current) setBusy(null)
      }
    })()
  }

  const revokeToken = (token: TursoPlatformToken) => {
    void (async () => {
      const confirmed = await confirm({
        title: t('development.database.platform.turso.revoke_title', { name: token.name }),
        description: t('development.database.platform.turso.revoke_description'),
        confirmLabel: t('development.database.platform.turso.revoke_confirm'),
        tone: 'danger',
      })
      if (!confirmed) return
      await run(`revoke:${token.id}`, (input) => revokeTursoPlatformToken({ ...input, tokenId: token.id, confirmProduction: true }), () => {
        setTokens((current) => current.filter((entry) => entry.id !== token.id))
        setStatus(t('development.database.platform.turso.revoked', { name: token.name }))
      })
    })()
  }

  const connectCreated = () => {
    if (!created) return
    void run('connect', async (input) => {
      const minted = await createTursoDatabaseToken({
        ...input,
        databaseName: created.database.name,
        authorization: 'full-access',
      })
      return await createConnection({
        type: 'turso',
        name: created.database.name,
        tursoUrl: `libsql://${created.database.hostname}`,
        secret: minted.token,
      })
    }, onConnected)
  }

  return (
    <section aria-label={t('development.database.platform.turso.title')} className="space-y-3 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-inset)] p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.turso.title')}</h3>
        {busy && <Loader2 size={14} className="animate-spin text-[var(--text-tertiary)]" />}
      </div>
      <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
        {t('development.database.platform.turso.description')}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('development.database.platform.turso.organization')} required>
          <Input
            aria-label={t('development.database.platform.turso.organization_aria')}
            value={organization}
            onChange={(event) => {
              invalidate()
              setOrganization(event.target.value)
            }}
            placeholder={editing ? t('development.database.platform.turso.organization_saved') : 'acme'}
            spellCheck={false}
          />
        </Field>
        <Field
          label={t('development.database.platform.turso.platform_token')}
          required
          hint={editing ? t('development.database.platform.turso.token_hint_keep') : t('development.database.platform.turso.token_hint_new')}
        >
          <Input
            aria-label={t('development.database.platform.turso.platform_token_aria')}
            type="password"
            value={platformToken}
            onChange={(event) => {
              invalidate()
              setPlatformToken(event.target.value)
            }}
            placeholder={editing ? t('development.database.platform.turso.token_placeholder_keep') : ''}
            spellCheck={false}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={loadOverview} disabled={Boolean(busy)}>
          {t('development.database.conn.load_databases')}
        </Button>
        {editing && (
          <Button size="sm" onClick={saveCredentials} disabled={Boolean(busy) || !organization.trim() || !platformToken.trim()}>
            {t('development.database.platform.turso.save_token')}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">{error}</p>}
      {status && <p role="status" className="rounded-[var(--r-md)] border border-[var(--success)]/30 bg-[var(--success-soft)] p-2 text-[length:var(--text-11)] text-[var(--success)]">{status}</p>}

      {overview ? (
        <div className="space-y-3">
          <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[length:var(--text-11)] text-[var(--text-secondary)]">
            <p className="font-medium text-[var(--text-primary)]">
              {t('development.database.platform.turso.quota', {
                plan: overview.quota.plan ?? t('development.database.platform.turso.plan_unavailable'),
                used: overview.quota.used,
                limit: overview.quota.limitKnown
                  ? overview.quota.limit === null ? t('development.database.platform.turso.unlimited') : overview.quota.limit
                  : t('development.database.platform.turso.unavailable'),
              })}
            </p>
            <p>{t('development.database.platform.turso.pitr_retention', { value: overview.retention.pitr })}</p>
            <p>{t('development.database.platform.turso.deleted_recovery', { value: overview.retention.deletedDatabase })}</p>
          </div>
          {overview.quotaWarning && <p role="status" className="text-[length:var(--text-11)] text-[var(--warning)]">{overview.quotaWarning}</p>}

          {capabilities.databaseManagement && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.turso.databases')}</h4>
                <Button size="sm" variant="ghost" onClick={() => chooseOperation('create')} disabled={Boolean(busy)}>{t('development.database.platform.turso.new_database')}</Button>
              </div>
              {overview.databases.length === 0 ? (
                <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.no_databases')}</p>
              ) : (
                <ul aria-label={t('development.database.platform.turso.databases_label')} className="space-y-2">
                  {overview.databases.map((database) => (
                    <li key={database.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                      <div className="min-w-0">
                        <p className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]" title={database.hostname}>{database.name}</p>
                        <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{database.group} · {database.primaryRegion || t('development.database.platform.turso.region_unavailable')}</p>
                        {database.parent && <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.from', { name: database.parent.name })}</p>}
                        {database.deleteProtection && <p className="text-[length:var(--text-11)] text-[var(--warning)]">{t('development.database.platform.turso.delete_protection')}</p>}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {capabilities.branching && <Button size="sm" variant="ghost" onClick={() => chooseOperation('branch', database)} disabled={Boolean(busy)}>{t('development.database.platform.turso.branch')}</Button>}
                        {capabilities.pointInTimeRecovery && <Button size="sm" variant="ghost" onClick={() => chooseOperation('pitr', database)} disabled={Boolean(busy)}>{t('development.database.platform.turso.pitr')}</Button>}
                        <Button size="sm" variant="ghost" onClick={() => removeDatabase(database)} disabled={Boolean(busy) || database.deleteProtection}>{t('common.delete')}</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <form className="space-y-3 border-t border-[var(--border-subtle)] pt-3" onSubmit={createDatabase}>
                <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                  {operation === 'create'
                    ? t('development.database.platform.turso.create_database')
                    : operation === 'branch'
                      ? t('development.database.platform.turso.create_branch')
                      : t('development.database.platform.turso.create_pitr')}
                </h4>
                {operation !== 'create' && <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.source_not_overwritten', { name: sourceDatabaseName })}</p>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('development.database.platform.turso.new_name')} required>
                    <Input aria-label={t('development.database.platform.turso.new_name')} value={databaseName} onChange={(event) => setDatabaseName(event.target.value)} pattern="[a-z0-9][a-z0-9-]*" maxLength={64} required spellCheck={false} />
                  </Field>
                  <Field label={t('development.database.platform.turso.group')} required>
                    <Input aria-label={t('development.database.platform.turso.group')} value={group} onChange={(event) => setGroup(event.target.value)} maxLength={64} required spellCheck={false} />
                  </Field>
                </div>
                {operation === 'pitr' && (
                  <Field label={t('development.database.platform.turso.recovery_timestamp')} required>
                    <Input aria-label={t('development.database.platform.turso.recovery_timestamp')} type="datetime-local" value={timestamp} onChange={(event) => setTimestamp(event.target.value)} required />
                  </Field>
                )}
                <Button type="submit" size="sm" loading={busy === 'create'} disabled={Boolean(busy)}>
                  {operation === 'create'
                    ? t('development.database.schema.create')
                    : operation === 'branch'
                      ? t('development.database.platform.turso.branch')
                      : t('development.database.platform.turso.pitr')}
                </Button>
              </form>

              {created && capabilities.databaseTokenCreation && (
                <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--success)]/30 bg-[var(--success-soft)] p-2">
                  <p className="text-[length:var(--text-11)] text-[var(--success)]">{t('development.database.platform.turso.created_needs_token', { name: created.database.name })}</p>
                  <Button size="sm" onClick={connectCreated} loading={busy === 'connect'} disabled={Boolean(busy)}>{t('development.database.platform.turso.connect')}</Button>
                </div>
              )}
            </>
          )}

          {editing && capabilities.apiTokenManagement ? (
            <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.turso.api_tokens')}</h4>
                <Button size="sm" variant="ghost" onClick={loadTokens} disabled={Boolean(busy)}>{t('development.database.platform.turso.load_tokens')}</Button>
              </div>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.token_metadata_hint')}</p>
              {tokens.length === 0 ? (
                <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.no_tokens')}</p>
              ) : (
                <ul className="space-y-2">
                  {tokens.map((token) => (
                    <li key={token.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{token.name}</p>
                        <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{[token.group, token.scopes.join(', '), token.owner?.username].filter(Boolean).join(' · ') || t('development.database.platform.turso.organization_scoped')}</p>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => revokeToken(token)} disabled={Boolean(busy)}>{t('development.database.platform.turso.revoke')}</Button>
                    </li>
                  ))}
                </ul>
              )}
              <form className="space-y-3" onSubmit={createPlatformToken}>
                <Field label={t('development.database.platform.turso.token_name')} required>
                  <Input aria-label={t('development.database.platform.turso.token_name')} value={tokenName} onChange={(event) => setTokenName(event.target.value)} maxLength={100} required spellCheck={false} />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('development.database.platform.turso.token_group')} hint={t('development.database.platform.turso.token_group_hint')}>
                    <Input aria-label={t('development.database.platform.turso.token_group')} value={tokenGroup} onChange={(event) => setTokenGroup(event.target.value)} maxLength={64} spellCheck={false} />
                  </Field>
                  <Field label={t('development.database.platform.turso.token_scopes')} hint={t('development.database.platform.turso.token_scopes_hint')}>
                    <Input aria-label={t('development.database.platform.turso.token_scopes')} value={tokenScopes} onChange={(event) => setTokenScopes(event.target.value)} placeholder={t('development.database.platform.turso.token_scopes_placeholder')} spellCheck={false} />
                  </Field>
                </div>
                <Button type="submit" size="sm" loading={busy === 'token-create'} disabled={Boolean(busy) || !resolvedOrganization || !tokenName.trim()}>{t('development.database.platform.turso.create_token')}</Button>
              </form>
            </div>
          ) : (
            <p className="border-t border-[var(--border-subtle)] pt-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.save_before_tokens')}</p>
          )}
        </div>
      ) : (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.load_to_manage')}</p>
      )}
    </section>
  )
}
