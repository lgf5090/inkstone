import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpen, Check, Copy, Container, KeyRound, ListChecks, Server, ShieldCheck, TriangleAlert } from 'lucide-react'
import { t } from '../../../../lib/i18n'
import { copyText } from '../../../../lib/clipboard'
import { Button } from '../../../../components/primitives'
import { useUiStore } from '../../../../lib/ui-store'

function Section({
  icon,
  title,
  children,
}: {
  icon: ReactNode
  title: string
  children: ReactNode
}) {
  return (
    <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
      <header className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <span className="text-[var(--accent)]">{icon}</span>
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{title}</h3>
      </header>
      <div className="space-y-2 p-4 text-[length:var(--text-12)] leading-relaxed text-[var(--text-secondary)]">
        {children}
      </div>
    </section>
  )
}

function Bullet({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2">
      <span aria-hidden="true" className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[var(--text-tertiary)]" />
      <span className="min-w-0">{children}</span>
    </p>
  )
}

export function HelpView({
  proxyBase,
  hasProxyToken,
  platformCount,
  onShowSettings,
  onShowStats,
}: {
  proxyBase: string
  hasProxyToken: boolean
  platformCount: number
  onShowSettings: () => void
  onShowStats: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  async function copyValue(value: string, key: string): Promise<void> {
    const ok = await copyText(value)
    if (!ok) {
      useUiStore.getState().toast(t('development.xget.converter.copy_failed'), 'error')
      return
    }
    useUiStore.getState().toast(t('development.xget.common.copied'), 'success')
    setCopiedKey(key)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopiedKey(''), 1500)
  }

  async function copyBase(): Promise<void> {
    const ok = await copyText(proxyBase)
    if (!ok) {
      useUiStore.getState().toast(t('development.xget.converter.copy_failed'), 'error')
      return
    }
    useUiStore.getState().toast(t('development.xget.common.copied'), 'success')
    setCopied(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopied(false), 1500)
  }

  let origin = ''
  try {
    origin = new URL(proxyBase).origin
  } catch {
    origin = proxyBase
  }
  const dockerHost = origin.replace(/^https?:\/\//, '')
  const dockerPull = dockerHost ? `docker pull ${dockerHost}/library/nginx:latest` : ''
  const dockerDaemon = origin
    ? `{\n  "registry-mirrors": ["${origin}"]\n}`
    : ''

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <BookOpen size={16} className="text-[var(--accent)]" />
        <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
          {t('development.xget.help.title')}
        </h2>
        <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('development.xget.help.subtitle', { count: platformCount })}
        </span>
      </div>

      <Section icon={<Server size={15} />} title={t('development.xget.help.proxy_title')}>
        <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2">
          <code className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)] text-[var(--text-primary)]" title={proxyBase}>
            {proxyBase}
          </code>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('development.xget.common.copy')}
            onClick={() => void copyBase()}
          >
            {copied ? <Check size={14} className="text-[var(--success)]" /> : <Copy size={14} />}
          </Button>
        </div>
        <p>{t('development.xget.help.proxy_hint')}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={onShowSettings}>
            {t('development.xget.help.open_settings')}
          </Button>
          <Button variant="secondary" size="sm" onClick={onShowStats}>
            {t('development.xget.help.open_stats')}
          </Button>
        </div>
      </Section>

      <Section icon={<KeyRound size={15} />} title={t('development.xget.help.auth_title')}>
        {hasProxyToken ? (
          <>
            <p>{t('development.xget.help.auth_on')}</p>
            <code className="block rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-2.5 py-2 font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">
              {'X-Xget-Token: <token>'}
            </code>
          </>
        ) : (
          <p>{t('development.xget.help.auth_off')}</p>
        )}
      </Section>

      <Section icon={<ShieldCheck size={15} />} title={t('development.xget.help.limits_title')}>
        <Bullet>{t('development.xget.help.limit_methods')}</Bullet>
        <Bullet>{t('development.xget.help.limit_docker')}</Bullet>
        <Bullet>{t('development.xget.help.limit_private')}</Bullet>
      </Section>

      <Section icon={<Container size={15} />} title={t('development.xget.help.docker_title')}>
        {dockerPull && (
          <div>
            <p className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.xget.help.docker_pull_label')}
            </p>
            <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2">
              <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">
                {dockerPull}
              </code>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('development.xget.common.copy')}
                onClick={() => void copyValue(dockerPull, 'docker-pull')}
              >
                {copiedKey === 'docker-pull' ? <Check size={14} className="text-[var(--success)]" /> : <Copy size={14} />}
              </Button>
            </div>
          </div>
        )}
        {dockerDaemon && (
          <div>
            <p className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.xget.help.docker_daemon_label')}
            </p>
            <pre className="overflow-x-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2 font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">
              {dockerDaemon}
            </pre>
          </div>
        )}
        <Bullet>{t('development.xget.help.limit_docker')}</Bullet>
      </Section>

      <Section icon={<ListChecks size={15} />} title={t('development.xget.help.cache_title')}>
        <Bullet>{t('development.xget.help.cache_status')}</Bullet>
        <Bullet>{t('development.xget.help.cache_stats')}</Bullet>
      </Section>

      <Section icon={<TriangleAlert size={15} />} title={t('development.xget.help.errors_title')}>
        <Bullet>{t('development.xget.help.error_401')}</Bullet>
        <Bullet>{t('development.xget.help.error_429')}</Bullet>
        <Bullet>{t('development.xget.help.error_502')}</Bullet>
      </Section>
    </div>
  )
}
