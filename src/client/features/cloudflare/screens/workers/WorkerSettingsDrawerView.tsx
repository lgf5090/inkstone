
import { ExternalLink, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { Field, Input, Switch } from '../../../../components/form'
import { LoadingBlock } from '../../../../components/feedback'
import { Drawer } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { Tabs } from '../../../../components/tabs'
import { t as uiT } from '../../../../lib/i18n'
import { type WorkerCronSchedule, type WorkerDeployment, type WorkerDomain, type WorkerRoute, type WorkerSettings, type WorkerSubdomain, type ZoneOption } from '../../api/workers'
import { CopyButton } from '../../components/CopyButton'
import { CodeEditor } from '../../components/CodeEditor'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { EnvSyncDialog } from './EnvSyncDialog'
import { CRON_PRESETS, dateText } from './worker-settings-support'
import { WorkerBulkSecretModal, WorkerDomainModal, WorkerRouteModal, WorkerSecretModal } from './WorkerSettingsDialogs'
import type { SecretRow, SettingsTab } from './worker-settings-support'

import type { CloudflareTextKey } from '../../i18n'
import type { Dispatch, SetStateAction } from 'react'
export interface WorkerSettingsDrawerViewProps {
  open: boolean;
  onClose: () => void;
  t: (key: CloudflareTextKey, params?: { [x: string]: string | number | boolean | null | undefined; }) => string;
  tab: SettingsTab;
  saving: boolean;
  saveSchedules: () => Promise<void>;
  tabItems: { id: SettingsTab; label: string; }[];
  onTabChange: (next: SettingsTab) => void;
  error: string;
  loading: boolean;
  setEnvSyncOpen: Dispatch<SetStateAction<boolean>>;
  setBulkText: Dispatch<SetStateAction<string>>;
  setBulkOpen: Dispatch<SetStateAction<boolean>>;
  openSecretModal: (row?: SecretRow) => void;
  secrets: SecretRow[];
  deleteSecret: (row: SecretRow) => Promise<void>;
  schedules: WorkerCronSchedule[];
  describeCron: (cron: string) => string;
  cronPreset: string;
  applyPreset: (value: string) => void;
  setShowCronFields: Dispatch<SetStateAction<boolean>>;
  showCronFields: boolean;
  cronMin: string;
  setCronMin: Dispatch<SetStateAction<string>>;
  cronHour: string;
  setCronHour: Dispatch<SetStateAction<string>>;
  cronDay: string;
  setCronDay: Dispatch<SetStateAction<string>>;
  cronMon: string;
  setCronMon: Dispatch<SetStateAction<string>>;
  cronDow: string;
  setCronDow: Dispatch<SetStateAction<string>>;
  setCronPreset: Dispatch<SetStateAction<string>>;
  builtCron: string;
  cronExpressions: string[];
  addCron: () => void;
  setCronExpressions: Dispatch<SetStateAction<string[]>>;
  openDomainModal: () => Promise<void>;
  domains: WorkerDomain[];
  deleteDomain: (row: WorkerDomain) => Promise<void>;
  subdomain: WorkerSubdomain | null;
  toggleSubdomain: (next: boolean) => Promise<void>;
  settings: WorkerSettings | null;
  updateSetting: (patch: Record<string, unknown>) => Promise<void>;
  removeTag: (tag: string) => Promise<void>;
  tagDraft: string;
  setTagDraft: Dispatch<SetStateAction<string>>;
  addTag: () => Promise<void>;
  routeZoneId: string;
  zoneOptions: { value: string; label: string; }[];
  setRouteZoneId: Dispatch<SetStateAction<string>>;
  loadRoutes: () => Promise<void>;
  openRouteModal: () => Promise<void>;
  routes: WorkerRoute[];
  deleteRoute: (row: WorkerRoute) => Promise<void>;
  contentLoading: boolean;
  loadContent: () => Promise<void>;
  content: string;
  loadDeployments: () => Promise<void>;
  deployments: WorkerDeployment[];
  deleteDeployment: (deployment: WorkerDeployment) => Promise<void>;
  secretModal: boolean;
  secretEditing: boolean;
  secretForm: { name: string; type: "plain_text" | "secret_text"; value: string; };
  setSecretForm: Dispatch<SetStateAction<{ name: string; type: "plain_text" | "secret_text"; value: string; }>>;
  setSecretModal: Dispatch<SetStateAction<boolean>>;
  saveSecret: () => Promise<void>;
  bulkOpen: boolean;
  bulkText: string;
  saveBulkSecrets: () => Promise<void>;
  domainModal: boolean;
  domainZone: string;
  domainSub: string;
  domainEnvironment: string;
  setDomainModal: Dispatch<SetStateAction<boolean>>;
  addDomain: () => Promise<void>;
  setDomainZone: Dispatch<SetStateAction<string>>;
  setDomainSub: Dispatch<SetStateAction<string>>;
  setDomainEnvironment: Dispatch<SetStateAction<string>>;
  routeModal: boolean;
  routeForm: { zoneId: string; pattern: string; };
  zones: ZoneOption[];
  setRouteModal: Dispatch<SetStateAction<boolean>>;
  addRoute: () => Promise<void>;
  setRouteForm: Dispatch<SetStateAction<{ zoneId: string; pattern: string; }>>;
  envSyncOpen: boolean;
  accountId: string;
  name: string;
  loadSecrets: () => Promise<void>;
}

export function WorkerSettingsDrawerView({
  open,
  onClose,
  t,
  tab,
  saving,
  saveSchedules,
  tabItems,
  onTabChange,
  error,
  loading,
  setEnvSyncOpen,
  setBulkText,
  setBulkOpen,
  openSecretModal,
  secrets,
  deleteSecret,
  schedules,
  describeCron,
  cronPreset,
  applyPreset,
  setShowCronFields,
  showCronFields,
  cronMin,
  setCronMin,
  cronHour,
  setCronHour,
  cronDay,
  setCronDay,
  cronMon,
  setCronMon,
  cronDow,
  setCronDow,
  setCronPreset,
  builtCron,
  cronExpressions,
  addCron,
  setCronExpressions,
  openDomainModal,
  domains,
  deleteDomain,
  subdomain,
  toggleSubdomain,
  settings,
  updateSetting,
  removeTag,
  tagDraft,
  setTagDraft,
  addTag,
  routeZoneId,
  zoneOptions,
  setRouteZoneId,
  loadRoutes,
  openRouteModal,
  routes,
  deleteRoute,
  contentLoading,
  loadContent,
  content,
  loadDeployments,
  deployments,
  deleteDeployment,
  secretModal,
  secretEditing,
  secretForm,
  setSecretForm,
  setSecretModal,
  saveSecret,
  bulkOpen,
  bulkText,
  saveBulkSecrets,
  domainModal,
  domainZone,
  domainSub,
  domainEnvironment,
  setDomainModal,
  addDomain,
  setDomainZone,
  setDomainSub,
  setDomainEnvironment,
  routeModal,
  routeForm,
  zones,
  setRouteModal,
  addRoute,
  setRouteForm,
  envSyncOpen,
  accountId,
  name,
  loadSecrets,
}: WorkerSettingsDrawerViewProps) {
  return (<>
      <Drawer
        open={open}
        onClose={onClose}
        width={880}
        title={t('cloudflare.worker_settings.drawer_title', { name })}
        bodyClassName="p-3"
        footer={tab === 'schedules' ? (
          <Button size="sm" variant="primary" loading={saving} onClick={() => void saveSchedules()}>
            {t('cloudflare.worker_settings.save_schedules')}
          </Button>
        ) : undefined}
      >
        <div className="mb-3">
          <Tabs
            value={tab}
            items={tabItems}
            onChange={onTabChange}
            label={t('common.tabs')}
            className="sticky top-0 z-[var(--z-sticky)] bg-[var(--bg-surface)] pb-1"
          />
        </div>
        {error && (
          <p role="alert" className="mb-3 rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)] text-[var(--danger)]">
            {error}
          </p>
        )}
        {loading ? <LoadingBlock /> : (
          <>
            {tab === 'secrets' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('cloudflare.worker_settings.env_and_secrets')}
                  </p>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setEnvSyncOpen(true)}>
                      {t('cloudflare.worker_settings.sync_to_other')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setBulkText('')
                        setBulkOpen(true)
                      }}
                    >
                      {t('cloudflare.worker_settings.bulk_import')}
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => openSecretModal()}>
                      {t('cloudflare.worker_settings.add_var')}
                    </Button>
                  </div>
                </div>
                <TableScroll label={t('cloudflare.worker_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th>{t('cloudflare.worker_settings.secret_name')}</Th>
                      <Th>{t('cloudflare.worker_settings.secret_type')}</Th>
                      <Th>{t('cloudflare.worker_settings.var_value_label')}</Th>
                      <Th className="w-32">{t('cloudflare.workers.table.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {secrets.map((row) => (
                      <Tr key={`${row.type}-${row.name}`}>
                        <Td>{row.name}</Td>
                        <Td>
                          <Badge tone={row.type === 'secret_text' ? 'warning' : 'accent'}>
                            {row.type === 'secret_text'
                              ? t('cloudflare.workers.env_vars.secret_label')
                              : t('cloudflare.workers.env_vars.plain_label')}
                          </Badge>
                        </Td>
                        <Td className="font-mono text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                          {row.type === 'secret_text' ? '******' : row.value || '—'}
                        </Td>
                        <Td>
                          <div className="flex gap-1">
                            <Button size="sm" variant="ghost" onClick={() => openSecretModal(row)}>
                              {uiT('common.edit')}
                            </Button>
                            <IconButton label={uiT('common.delete')} size="sm" onClick={() => void deleteSecret(row)}>
                              <Trash2 size={13} />
                            </IconButton>
                          </div>
                        </Td>
                      </Tr>
                    ))}
                    {secrets.length === 0 && (
                      <Tr>
                        <Td colSpan={4} className="py-6 text-center text-[var(--text-tertiary)]">
                          {t('share.no_data_yet')}
                        </Td>
                      </Tr>
                    )}
                  </TBody>
                </Table></TableScroll>
              </div>
            )}

            {tab === 'schedules' && (
              <div className="space-y-3">
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('cloudflare.worker_settings.schedules_hint')}
                </p>
                {schedules.length > 0 && (
                  <TableScroll label={t('cloudflare.worker_settings.drawer_title', { name })}><Table>
                    <THead>
                      <Tr>
                        <Th>{t('cloudflare.worker_settings.cron_expr')}</Th>
                        <Th>{t('cloudflare.worker_settings.modified_time')}</Th>
                      </Tr>
                    </THead>
                    <TBody>
                      {schedules.map((schedule) => (
                        <Tr key={schedule.id ?? schedule.cron}>
                          <Td>
                            <span className="font-mono">{schedule.cron}</span>
                            <span className="ml-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                              {describeCron(schedule.cron)}
                            </span>
                          </Td>
                          <Td>{dateText(schedule.modified_on)}</Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table></TableScroll>
                )}
                <div className="space-y-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
                  <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                    {t('cloudflare.worker_settings.build_cron')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {CRON_PRESETS.map((preset) => (
                      <Button
                        key={preset.value}
                        size="sm"
                        variant={cronPreset === preset.value ? 'primary' : 'secondary'}
                        onClick={() => applyPreset(preset.value)}
                      >
                        {t(preset.key)}
                      </Button>
                    ))}
                    <Button size="sm" variant="secondary" onClick={() => setShowCronFields((value) => !value)}>
                      {showCronFields ? t('cloudflare.worker_settings.collapse') : t('cloudflare.worker_settings.custom')}
                    </Button>
                  </div>
                  {showCronFields && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {([
                        [t('cloudflare.worker_settings.minute'), cronMin, setCronMin],
                        [t('cloudflare.worker_settings.hour'), cronHour, setCronHour],
                        [t('cloudflare.worker_settings.day'), cronDay, setCronDay],
                        [t('cloudflare.worker_settings.month'), cronMon, setCronMon],
                        [t('cloudflare.worker_settings.week'), cronDow, setCronDow],
                      ] as const).map(([label, value, setter]) => (
                        <Field key={label} label={label}>
                          <Input
                            value={value}
                            onChange={(event) => {
                              setter(event.target.value)
                              setCronPreset('')
                            }}
                          />
                        </Field>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="accent" className="font-mono">{builtCron}</Badge>
                    <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{describeCron(builtCron)}</span>
                    <Button size="sm" variant="secondary" disabled={cronExpressions.includes(builtCron)} onClick={addCron}>
                      {t('cloudflare.worker_settings.add_to_list')}
                    </Button>
                  </div>
                  {cronExpressions.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {cronExpressions.map((cron) => (
                        <span key={cron} className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-sunken)] px-2 py-0.5">
                          <span className="font-mono text-[length:var(--text-11-5)]">{cron}</span>
                          <IconButton
                            label={uiT('common.remove')}
                            size="xs"
                            onClick={() => setCronExpressions((current) => current.filter((item) => item !== cron))}
                          >
                            <X size={11} />
                          </IconButton>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                      {t('cloudflare.worker_settings.no_cron')}
                    </p>
                  )}
                </div>
              </div>
            )}

            {tab === 'domains' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('cloudflare.worker_settings.domains_hint')}
                  </p>
                  <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => void openDomainModal()}>
                    {t('cloudflare.worker_settings.add_domain')}
                  </Button>
                </div>
                <TableScroll label={t('cloudflare.worker_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th>{t('cloudflare.worker_settings.domain')}</Th>
                      <Th>{t('cloudflare.worker_settings.environment')}</Th>
                      <Th className="w-40">{t('cloudflare.workers.table.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {domains.map((row) => (
                      <Tr key={row.id}>
                        <Td>
                          <a
                            href={`https://${row.hostname}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[var(--accent)] hover:underline"
                          >
                            {row.hostname}
                          </a>
                        </Td>
                        <Td><Badge tone={row.environment === 'production' ? 'success' : 'warning'}>{row.environment || '—'}</Badge></Td>
                        <Td>
                          <div className="flex gap-1">
                            <a
                              href={`https://${row.hostname}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={t('cloudflare.worker_settings.open')}
                              className="inline-flex size-8 items-center justify-center rounded-[var(--r-md)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:size-6"
                            >
                              <ExternalLink size={13} />
                            </a>
                            <IconButton label={uiT('common.delete')} size="sm" onClick={() => void deleteDomain(row)}>
                              <Trash2 size={13} />
                            </IconButton>
                          </div>
                        </Td>
                      </Tr>
                    ))}
                    {domains.length === 0 && (
                      <Tr>
                        <Td colSpan={3} className="py-6 text-center text-[var(--text-tertiary)]">
                          {t('share.no_data_yet')}
                        </Td>
                      </Tr>
                    )}
                  </TBody>
                </Table></TableScroll>
              </div>
            )}

            {tab === 'subdomain' && (
              <div className="space-y-3">
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('cloudflare.worker_settings.subdomain_hint')}
                </p>
                {subdomain && (
                  <div className="space-y-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[length:var(--text-12-5)]">{t('cloudflare.worker_settings.enable_status')}</span>
                      <Badge tone={subdomain.enabled ? 'success' : 'neutral'}>
                        {subdomain.enabled ? t('cloudflare.worker_settings.enabled') : t('cloudflare.worker_settings.not_enabled')}
                      </Badge>
                      <Switch
                        checked={subdomain.enabled === true}
                        label={t('cloudflare.worker_settings.enable_status')}
                        disabled={saving}
                        onChange={(next) => void toggleSubdomain(next)}
                      />
                    </div>
                    {subdomain.previews_enabled !== undefined && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[length:var(--text-12-5)]">{t('cloudflare.worker_settings.preview_deploy')}</span>
                        <Badge tone={subdomain.previews_enabled ? 'success' : 'neutral'}>
                          {subdomain.previews_enabled ? t('cloudflare.worker_settings.enabled') : t('cloudflare.worker_settings.not_enabled')}
                        </Badge>
                      </div>
                    )}
                    {subdomain.url ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[length:var(--text-12-5)]">{t('cloudflare.worker_settings.access_url')}</span>
                        <a
                          href={subdomain.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="break-all text-[var(--accent)] hover:underline"
                        >
                          {subdomain.url}
                        </a>
                        <CopyButton text={subdomain.url} />
                      </div>
                    ) : subdomain.accountSubdomain === '' ? (
                      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                        {t('cloudflare.worker_settings.subdomain_not_configured')}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            )}

            {tab === 'settings' && (
              <div className="space-y-3">
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('cloudflare.worker_settings.script_settings_hint')}
                </p>
                {settings && (
                  <div className="space-y-4 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[length:var(--text-12-5)]">{t('cloudflare.worker_settings.observability')}</span>
                      <Switch
                        checked={settings.observability?.enabled === true}
                        label={t('cloudflare.worker_settings.observability')}
                        onChange={(next) => void updateSetting({ observability: { enabled: next } })}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[length:var(--text-12-5)]">{t('cloudflare.workers.table.logs_btn')}</span>
                      <Switch
                        checked={settings.logpush === true}
                        label={t('cloudflare.workers.table.logs_btn')}
                        onChange={(next) => void updateSetting({ logpush: next })}
                      />
                    </div>
                    <div className="space-y-2">
                      <span className="text-[length:var(--text-12-5)]">{t('cloudflare.worker_settings.tags')}</span>
                      <div className="flex flex-wrap gap-1.5">
                        {(settings.tags ?? []).map((tag) => (
                          <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-sunken)] px-2 py-0.5">
                            <span className="text-[length:var(--text-11-5)]">{tag}</span>
                            <IconButton label={uiT('common.remove')} size="xs" onClick={() => void removeTag(tag)}>
                              <X size={11} />
                            </IconButton>
                          </span>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <Input
                          value={tagDraft}
                          aria-label={t('cloudflare.worker_settings.tags')}
                          placeholder={t('cloudflare.worker_settings.tags')}
                          className="w-48"
                          onChange={(event) => setTagDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                              event.preventDefault()
                              void addTag()
                            }
                          }}
                        />
                        <Button size="sm" variant="secondary" onClick={() => void addTag()}>
                          {t('cloudflare.worker_settings.add_to_list')}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {tab === 'routes' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-72">
                    <SelectMenu
                      label={t('cloudflare.worker_settings.select_zone')}
                      value={routeZoneId}
                      options={zoneOptions}
                      onChange={setRouteZoneId}
                      placeholder={t('cloudflare.worker_settings.select_zone')}
                      width={280}
                    />
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => void loadRoutes()}>
                    {t('cloudflare.worker_settings.load_routes')}
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => void openRouteModal()}>
                    {t('cloudflare.worker_settings.add_route')}
                  </Button>
                </div>
                <TableScroll label={t('cloudflare.worker_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th>{t('cloudflare.worker_settings.pattern')}</Th>
                      <Th>{t('cloudflare.workers.script_source')}</Th>
                      <Th>{t('cloudflare.accounts.table.id')}</Th>
                      <Th className="w-24">{t('cloudflare.workers.table.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {routes.map((route) => (
                      <Tr key={route.id}>
                        <Td className="font-mono">{route.pattern}</Td>
                        <Td>{route.script || '—'}</Td>
                        <Td className="font-mono text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{route.id}</Td>
                        <Td>
                          <IconButton label={uiT('common.delete')} size="sm" onClick={() => void deleteRoute(route)}>
                            <Trash2 size={13} />
                          </IconButton>
                        </Td>
                      </Tr>
                    ))}
                    {routes.length === 0 && (
                      <Tr>
                        <Td colSpan={4} className="py-6 text-center text-[var(--text-tertiary)]">
                          {t('share.no_data_yet')}
                        </Td>
                      </Tr>
                    )}
                  </TBody>
                </Table></TableScroll>
              </div>
            )}

            {tab === 'source' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('cloudflare.worker_settings.source_hint')}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<RefreshCw size={13} />}
                      loading={contentLoading}
                      onClick={() => void loadContent()}
                    >
                      {uiT('common.refresh')}
                    </Button>
                    {content && <CopyButton text={content} label={t('cloudflare.worker_settings.copy')} />}
                  </div>
                </div>
                {content ? (
                  <CodeEditor
                    value={content}
                    readOnly
                    minHeight={360}
                    ariaLabel={t('cloudflare.worker_settings.source_label')}
                  />
                ) : (
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {contentLoading ? t('common.loading') : t('cloudflare.worker_settings.source_empty')}
                  </p>
                )}
              </div>
            )}

            {tab === 'deployments' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('cloudflare.worker_settings.deployments_hint')}
                  </p>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RefreshCw size={13} />}
                    onClick={() => void loadDeployments()}
                  >
                    {uiT('common.refresh')}
                  </Button>
                </div>
                <TableScroll label={t('cloudflare.worker_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th>{t('cloudflare.accounts.table.id')}</Th>
                      <Th>{t('cloudflare.worker_settings.created_time')}</Th>
                      <Th>{t('cloudflare.worker_settings.source_label')}</Th>
                      <Th>{t('cloudflare.accounts.table.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {deployments.map((deployment) => (
                      <Tr key={deployment.id ?? `${deployment.created_on}-${deployment.source}`}>
                        <Td className="font-mono text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{deployment.id ?? '—'}</Td>
                        <Td>{dateText(deployment.created_on)}</Td>
                        <Td>{deployment.source || '—'}</Td>
                        <Td>
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={saving}
                            disabled={!deployment.id}
                            onClick={() => void deleteDeployment(deployment)}
                          >
                            {uiT('common.delete')}
                          </Button>
                        </Td>
                      </Tr>
                    ))}
                    {deployments.length === 0 && (
                      <Tr>
                        <Td colSpan={4} className="py-6 text-center text-[var(--text-tertiary)]">
                          {t('share.no_data_yet')}
                        </Td>
                      </Tr>
                    )}
                  </TBody>
                </Table></TableScroll>
              </div>
            )}
          </>
        )}
      </Drawer>

      <WorkerSecretModal
        open={secretModal}
        editing={secretEditing}
        form={secretForm}
        saving={saving}
        onChange={setSecretForm}
        onClose={() => setSecretModal(false)}
        onSave={() => void saveSecret()}
      />

      <WorkerBulkSecretModal
        open={bulkOpen}
        text={bulkText}
        saving={saving}
        onClose={() => setBulkOpen(false)}
        onSubmit={() => void saveBulkSecrets()}
        onTextChange={setBulkText}
      />

      <WorkerDomainModal
        open={domainModal}
        zone={domainZone}
        sub={domainSub}
        environment={domainEnvironment}
        zoneOptions={zoneOptions}
        saving={saving}
        onClose={() => setDomainModal(false)}
        onSave={() => void addDomain()}
        onZoneChange={setDomainZone}
        onSubChange={setDomainSub}
        onEnvironmentChange={setDomainEnvironment}
      />

      <WorkerRouteModal
        open={routeModal}
        form={routeForm}
        zones={zones}
        zoneOptions={zoneOptions}
        saving={saving}
        onClose={() => setRouteModal(false)}
        onSave={() => void addRoute()}
        onFormChange={setRouteForm}
      />

      <EnvSyncDialog
        open={envSyncOpen}
        onClose={() => setEnvSyncOpen(false)}
        accountId={accountId}
        workerName={name}
        sourceKeys={secrets}
        onDone={() => void loadSecrets()}
      />
    </>);
}
