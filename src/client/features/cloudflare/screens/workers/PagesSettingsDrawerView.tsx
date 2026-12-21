
import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Checkbox, Field, Input, Segmented } from '../../../../components/form'
import { LoadingBlock } from '../../../../components/feedback'
import { Modal } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { Tabs } from '../../../../components/tabs'
import { t as uiT } from '../../../../lib/i18n'
import { type PagesDeployment, type PagesDeploymentLog, type PagesDomain, type PagesProject } from '../../api/workers'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Dialog, DrawerShell, dateText } from './pages-settings-support'
import type { BindingRow, BindingTypeKey, PagesTab } from './pages-settings-support'

import type { CloudflareTextKey } from '../../i18n'
import type { Dispatch, SetStateAction } from 'react'
export interface PagesSettingsDrawerViewProps {
  open: boolean;
  onClose: () => void;
  t: (key: CloudflareTextKey, params?: { [x: string]: string | number | boolean | null | undefined; }) => string;
  name: string;
  tab: PagesTab;
  setSelectedDeployments: Dispatch<SetStateAction<string[]>>;
  Set: SetConstructor;
  pageRows: PagesDeployment[];
  selectedDeployments: string[];
  saving: boolean;
  deleteDeployments: () => Promise<void>;
  loadDeployments: () => Promise<void>;
  openBuild: () => void;
  tabItems: { id: PagesTab; label: string; }[];
  setTab: Dispatch<SetStateAction<PagesTab>>;
  error: string;
  loading: boolean;
  project: PagesProject | null;
  saveBuildConfig: () => Promise<void>;
  buildCommand: string;
  setBuildCommand: Dispatch<SetStateAction<string>>;
  buildOutput: string;
  setBuildOutput: Dispatch<SetStateAction<string>>;
  buildRoot: string;
  setBuildRoot: Dispatch<SetStateAction<string>>;
  openDomainModal: () => Promise<void>;
  domains: PagesDomain[];
  removeDomain: (row: PagesDomain) => Promise<void>;
  openEnvModal: (row?: { name: string; type: "plain_text" | "secret_text"; value: string; }) => void;
  envVars: { name: string; type: "plain_text" | "secret_text"; value: string; }[];
  deleteEnv: (row: { name: string; }) => Promise<void>;
  openBindingModal: () => Promise<void>;
  bindings: BindingRow[];
  deleteBinding: (row: BindingRow) => Promise<void>;
  toggleDeployment: (id: string) => void;
  deploymentAction: string;
  retryDeployment: (row: PagesDeployment) => Promise<void>;
  rollbackDeployment: (row: PagesDeployment) => Promise<void>;
  openLogs: (row: PagesDeployment) => Promise<void>;
  deployments: PagesDeployment[];
  deploymentPage: number;
  setDeploymentPage: Dispatch<SetStateAction<number>>;
  pageCount: number;
  domainModal: boolean;
  setDomainModal: Dispatch<SetStateAction<boolean>>;
  addDomain: () => Promise<void>;
  domainZone: string;
  zoneOptions: { value: string; label: string; }[];
  setDomainZone: Dispatch<SetStateAction<string>>;
  domainSub: string;
  setDomainSub: Dispatch<SetStateAction<string>>;
  envModal: boolean;
  setEnvModal: Dispatch<SetStateAction<boolean>>;
  envEditing: boolean;
  saveEnv: () => Promise<void>;
  envForm: { name: string; value: string; type: "plain_text" | "secret_text"; };
  setEnvForm: Dispatch<SetStateAction<{ name: string; value: string; type: "plain_text" | "secret_text"; }>>;
  bindingModal: boolean;
  setBindingModal: Dispatch<SetStateAction<boolean>>;
  addBinding: () => Promise<void>;
  bindingType: BindingTypeKey;
  bindingTypeOptions: { value: BindingTypeKey; label: string; }[];
  setBindingType: Dispatch<SetStateAction<BindingTypeKey>>;
  loadBindingResources: (type: BindingTypeKey) => Promise<void>;
  bindingName: string;
  setBindingName: Dispatch<SetStateAction<string>>;
  bindingResource: string;
  bindingOptions: { value: string; label: string; }[];
  setBindingResource: Dispatch<SetStateAction<string>>;
  r2Disabled: boolean;
  buildModal: boolean;
  setBuildModal: Dispatch<SetStateAction<boolean>>;
  triggerBuild: () => Promise<void>;
  buildBranch: string;
  setBuildBranch: Dispatch<SetStateAction<string>>;
  logDeployment: PagesDeployment | null;
  setLogDeployment: Dispatch<SetStateAction<PagesDeployment | null>>;
  logLoading: boolean;
  logError: string;
  logLines: PagesDeploymentLog[];
}

export function PagesSettingsDrawerView({
  open,
  onClose,
  t,
  name,
  tab,
  setSelectedDeployments,
  Set,
  pageRows,
  selectedDeployments,
  saving,
  deleteDeployments,
  loadDeployments,
  openBuild,
  tabItems,
  setTab,
  error,
  loading,
  project,
  saveBuildConfig,
  buildCommand,
  setBuildCommand,
  buildOutput,
  setBuildOutput,
  buildRoot,
  setBuildRoot,
  openDomainModal,
  domains,
  removeDomain,
  openEnvModal,
  envVars,
  deleteEnv,
  openBindingModal,
  bindings,
  deleteBinding,
  toggleDeployment,
  deploymentAction,
  retryDeployment,
  rollbackDeployment,
  openLogs,
  deployments,
  deploymentPage,
  setDeploymentPage,
  pageCount,
  domainModal,
  setDomainModal,
  addDomain,
  domainZone,
  zoneOptions,
  setDomainZone,
  domainSub,
  setDomainSub,
  envModal,
  setEnvModal,
  envEditing,
  saveEnv,
  envForm,
  setEnvForm,
  bindingModal,
  setBindingModal,
  addBinding,
  bindingType,
  bindingTypeOptions,
  setBindingType,
  loadBindingResources,
  bindingName,
  setBindingName,
  bindingResource,
  bindingOptions,
  setBindingResource,
  r2Disabled,
  buildModal,
  setBuildModal,
  triggerBuild,
  buildBranch,
  setBuildBranch,
  logDeployment,
  setLogDeployment,
  logLoading,
  logError,
  logLines,
}: PagesSettingsDrawerViewProps) {
  return (<>
      <DrawerShell
        open={open}
        onClose={onClose}
        title={t('cloudflare.pages_settings.drawer_title', { name })}
        footer={tab === 'deployments' ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setSelectedDeployments((current) => [...new Set([...current, ...pageRows.map((row) => row.id)])])}
            >
              {t('cloudflare.pages_settings.select_all_page')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setSelectedDeployments([])}>
              {t('cloudflare.pages_settings.deselect_all')}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={selectedDeployments.length === 0 || saving}
              onClick={() => void deleteDeployments()}
            >
              {t('cloudflare.pages_settings.delete_selected', { count: selectedDeployments.length })}
            </Button>
            <Button size="sm" variant="secondary" icon={<RefreshCw size={13} />} onClick={() => void loadDeployments()}>
              {uiT('common.refresh')}
            </Button>
            <Button size="sm" variant="primary" icon={<Plus size={13} />} disabled={saving} onClick={openBuild}>
              {t('cloudflare.pages_settings.trigger_build')}
            </Button>
          </>
        ) : undefined}
      >
        <div className="mb-3">
          <Tabs
            value={tab}
            items={tabItems}
            onChange={setTab}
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
            {tab === 'info' && (
              <div className="space-y-3">
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('cloudflare.pages_settings.info_hint')}
                </p>
                {project && (
                  <dl className="grid grid-cols-1 gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3 sm:grid-cols-2">
                    {([
                      [t('cloudflare.pages_settings.name'), project.name ?? '—'],
                      [t('cloudflare.accounts.table.id'), project.id ?? '—'],
                      [t('cloudflare.pages_settings.production_branch'), project.production_branch ?? '—'],
                      [t('cloudflare.pages_settings.framework'), project.framework || '—'],
                      [t('cloudflare.pages_settings.subdomain'), project.subdomain ?? '—'],
                      [t('cloudflare.pages_settings.created_time'), dateText(project.created_on)],
                      [t('cloudflare.pages_settings.functions'), project.uses_functions ? uiT('common.on') : uiT('common.off')],
                    ] as const).map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{label}</dt>
                        <dd className="break-all text-[length:var(--text-12-5)] text-[var(--text-primary)]">{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <section className="space-y-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-secondary)]">
                      {t('cloudflare.pages_settings.build_config_title')}
                    </h3>
                    <Button size="sm" variant="secondary" loading={saving} onClick={() => void saveBuildConfig()}>
                      {uiT('common.save')}
                    </Button>
                  </div>
                  <Field label={t('cloudflare.pages_settings.build_command')}>
                    <Input
                      value={buildCommand}
                      placeholder={t('cloudflare.pages_settings.build_command_placeholder')}
                      className="font-mono text-[length:var(--text-11-5)]"
                      onChange={(event) => setBuildCommand(event.target.value)}
                    />
                  </Field>
                  <div className="flex flex-wrap gap-3">
                    <Field label={t('cloudflare.pages_settings.build_output')} className="min-w-40 flex-1">
                      <Input
                        value={buildOutput}
                        placeholder={t('cloudflare.pages_settings.build_output_placeholder')}
                        className="font-mono text-[length:var(--text-11-5)]"
                        onChange={(event) => setBuildOutput(event.target.value)}
                      />
                    </Field>
                    <Field label={t('cloudflare.pages_settings.build_root')} className="min-w-40 flex-1">
                      <Input
                        value={buildRoot}
                        placeholder={t('cloudflare.pages_settings.build_root_placeholder')}
                        className="font-mono text-[length:var(--text-11-5)]"
                        onChange={(event) => setBuildRoot(event.target.value)}
                      />
                    </Field>
                  </div>
                  <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('cloudflare.pages_settings.build_config_hint')}
                  </p>
                </section>
              </div>
            )}

            {tab === 'domains' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('cloudflare.pages_settings.domains_hint')}
                  </p>
                  <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => void openDomainModal()}>
                    {t('cloudflare.pages_settings.add_domain')}
                  </Button>
                </div>
                <TableScroll label={t('cloudflare.pages_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th>{t('cloudflare.pages_settings.domain')}</Th>
                      <Th>{t('cloudflare.pages_settings.status')}</Th>
                      <Th className="w-40">{t('cloudflare.workers.table.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {domains.map((row) => (
                      <Tr key={row.name}>
                        <Td>
                          <a
                            href={`https://${row.name}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[var(--accent)] hover:underline"
                          >
                            {row.name}
                          </a>
                        </Td>
                        <Td><Badge tone={row.status === 'active' ? 'success' : 'warning'}>{row.status || '—'}</Badge></Td>
                        <Td>
                          <IconButton label={uiT('common.delete')} size="sm" onClick={() => void removeDomain(row)}>
                            <Trash2 size={13} />
                          </IconButton>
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

            {tab === 'env' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('cloudflare.pages_settings.env_vars_hint')}
                  </p>
                  <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => openEnvModal()}>
                    {t('cloudflare.pages_settings.add_var')}
                  </Button>
                </div>
                <TableScroll label={t('cloudflare.pages_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th>{t('cloudflare.pages_settings.var_name')}</Th>
                      <Th>{t('cloudflare.pages_settings.var_type')}</Th>
                      <Th>{t('cloudflare.pages_settings.var_value')}</Th>
                      <Th className="w-32">{t('cloudflare.workers.table.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {envVars.map((row) => (
                      <Tr key={row.name}>
                        <Td>{row.name}</Td>
                        <Td>
                          <Badge tone={row.type === 'secret_text' ? 'warning' : 'accent'}>
                            {row.type === 'secret_text'
                              ? t('cloudflare.pages_settings.secret_text')
                              : t('cloudflare.pages_settings.plain_text')}
                          </Badge>
                        </Td>
                        <Td className="font-mono text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{row.value}</Td>
                        <Td>
                          <div className="flex gap-1">
                            <Button size="sm" variant="ghost" onClick={() => openEnvModal(row)}>
                              {uiT('common.edit')}
                            </Button>
                            <IconButton label={uiT('common.delete')} size="sm" onClick={() => void deleteEnv(row)}>
                              <Trash2 size={13} />
                            </IconButton>
                          </div>
                        </Td>
                      </Tr>
                    ))}
                    {envVars.length === 0 && (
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

            {tab === 'bindings' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('cloudflare.pages_settings.bindings_hint')}
                  </p>
                  <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => void openBindingModal()}>
                    {t('cloudflare.pages_settings.add_binding')}
                  </Button>
                </div>
                <TableScroll label={t('cloudflare.pages_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th>{t('cloudflare.pages_settings.binding_type')}</Th>
                      <Th>{t('cloudflare.pages_settings.binding_name')}</Th>
                      <Th>{t('cloudflare.pages_settings.binding_resource')}</Th>
                      <Th className="w-24">{t('cloudflare.workers.table.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {bindings.map((row) => (
                      <Tr key={`${row.typeKey}-${row.name}`}>
                        <Td><Badge tone={row.typeKey === 'kv_namespaces' ? 'accent' : row.typeKey === 'd1_databases' ? 'warning' : 'success'}>{row.typeLabel}</Badge></Td>
                        <Td>{row.name}</Td>
                        <Td className="font-mono text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{row.value}</Td>
                        <Td>
                          <IconButton label={uiT('common.delete')} size="sm" onClick={() => void deleteBinding(row)}>
                            <Trash2 size={13} />
                          </IconButton>
                        </Td>
                      </Tr>
                    ))}
                    {bindings.length === 0 && (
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

            {tab === 'deployments' && (
              <div className="space-y-3">
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('cloudflare.pages_settings.deployments_hint')}
                </p>
                <TableScroll label={t('cloudflare.pages_settings.drawer_title', { name })}><Table>
                  <THead>
                    <Tr>
                      <Th className="w-10">
                        <span className="sr-only">{t('cloudflare.pages_settings.batch_delete_title')}</span>
                      </Th>
                      <Th>{t('cloudflare.accounts.table.id')}</Th>
                      <Th>{t('cloudflare.pages_settings.status')}</Th>
                      <Th>{t('cloudflare.pages_settings.stage')}</Th>
                      <Th>{t('cloudflare.workers.url')}</Th>
                      <Th>{t('cloudflare.pages_settings.created_time')}</Th>
                      <Th>{t('cloudflare.network.actions')}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {pageRows.map((row) => (
                      <Tr key={row.id}>
                        <Td>
                          <Checkbox
                            checked={selectedDeployments.includes(row.id)}
                            label={<span className="sr-only">{row.id}</span>}
                            onChange={() => toggleDeployment(row.id)}
                          />
                        </Td>
                        <Td className="font-mono text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{row.id}</Td>
                        <Td>
                          <Badge tone={row.environment === 'production' ? 'success' : 'accent'}>{row.environment || '—'}</Badge>
                          <Badge tone={row.latest_stage?.status === 'success' ? 'success' : row.latest_stage?.status === 'failure' ? 'danger' : 'neutral'} className="ml-1">
                            {row.latest_stage?.status || '—'}
                          </Badge>
                        </Td>
                        <Td>{row.latest_stage?.name || '—'}</Td>
                        <Td>
                          {row.url ? (
                            <a
                              href={row.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="break-all text-[length:var(--text-11-5)] text-[var(--accent)] hover:underline"
                            >
                              {row.url}
                            </a>
                          ) : '—'}
                        </Td>
                        <Td>{dateText(row.created_on)}</Td>
                        <Td>
                          <div className="flex flex-wrap gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              loading={deploymentAction === row.id}
                              disabled={Boolean(deploymentAction)}
                              onClick={() => void retryDeployment(row)}
                            >
                              {t('cloudflare.pages_settings.retry')}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={Boolean(deploymentAction)}
                              onClick={() => void rollbackDeployment(row)}
                            >
                              {t('cloudflare.pages_settings.rollback')}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void openLogs(row)}
                            >
                              {t('cloudflare.pages_settings.build_logs')}
                            </Button>
                          </div>
                        </Td>
                      </Tr>
                    ))}
                    {deployments.length === 0 && (
                      <Tr>
                        <Td colSpan={7} className="py-6 text-center text-[var(--text-tertiary)]">
                          {t('share.no_data_yet')}
                        </Td>
                      </Tr>
                    )}
                  </TBody>
                </Table></TableScroll>
                {deployments.length > 0 && (
                  <div className="flex items-center justify-end gap-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                    <Button size="sm" variant="secondary" disabled={deploymentPage <= 1} onClick={() => setDeploymentPage((page) => page - 1)}>
                      ‹
                    </Button>
                    <span>{deploymentPage} / {pageCount}</span>
                    <Button size="sm" variant="secondary" disabled={deploymentPage >= pageCount} onClick={() => setDeploymentPage((page) => page + 1)}>
                      ›
                    </Button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </DrawerShell>

      <Dialog
        open={domainModal}
        onClose={() => setDomainModal(false)}
        title={t('cloudflare.pages_settings.domain_modal_title')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setDomainModal(false)} disabled={saving}>
              {uiT('common.cancel')}
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void addDomain()}>
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={t('cloudflare.pages_settings.domain')} required>
            <div>
              <SelectMenu
                label={t('cloudflare.pages_settings.domain')}
                value={domainZone}
                options={zoneOptions}
                onChange={setDomainZone}
                placeholder={t('cloudflare.pages_settings.domain_placeholder')}
                width={360}
              />
            </div>
          </Field>
          {domainZone && (
            <Field label={t('cloudflare.pages_settings.subdomain')}>
              <div className="flex gap-2">
                <Input
                  value={domainSub}
                  placeholder={t('cloudflare.pages_settings.subdomain_placeholder')}
                  onChange={(event) => setDomainSub(event.target.value)}
                />
                <Input value={`.${domainZone}`} disabled className="w-2/5" />
              </div>
            </Field>
          )}
          {domainZone && (
            <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('cloudflare.pages_settings.preview')}: <Badge tone="accent" className="font-mono">{domainSub.trim() ? `${domainSub.trim()}.${domainZone}` : domainZone}</Badge>
            </p>
          )}
        </div>
      </Dialog>

      <Dialog
        open={envModal}
        onClose={() => setEnvModal(false)}
        title={envEditing
          ? t('cloudflare.pages_settings.env_modal_title_edit')
          : t('cloudflare.pages_settings.env_modal_title_add')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setEnvModal(false)} disabled={saving}>
              {uiT('common.cancel')}
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void saveEnv()}>
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={t('cloudflare.pages_settings.var_name')} required>
            <Input
              value={envForm.name}
              disabled={envEditing}
              placeholder={t('cloudflare.pages_settings.var_name_placeholder')}
              onChange={(event) => setEnvForm((form) => ({ ...form, name: event.target.value }))}
            />
          </Field>
          <Field label={t('cloudflare.pages_settings.var_value')}>
            <Input
              value={envForm.value}
              type={envForm.type === 'secret_text' ? 'password' : 'text'}
              placeholder={t('cloudflare.pages_settings.var_value_placeholder')}
              onChange={(event) => setEnvForm((form) => ({ ...form, value: event.target.value }))}
            />
          </Field>
          <Field label={t('cloudflare.pages_settings.var_type')}>
            <Segmented
              value={envForm.type}
              options={[
                { value: 'plain_text', label: t('cloudflare.pages_settings.plain_text') },
                { value: 'secret_text', label: t('cloudflare.pages_settings.secret_text') },
              ]}
              onChange={(next) => setEnvForm((form) => ({ ...form, type: next }))}
              label={t('cloudflare.pages_settings.var_type')}
            />
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={bindingModal}
        onClose={() => setBindingModal(false)}
        title={t('cloudflare.pages_settings.binding_modal_title')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setBindingModal(false)} disabled={saving}>
              {uiT('common.cancel')}
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void addBinding()}>
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={t('cloudflare.pages_settings.binding_type')}>
            <div>
              <SelectMenu
                label={t('cloudflare.pages_settings.binding_type')}
                value={bindingType}
                options={bindingTypeOptions}
                onChange={(next) => {
                  setBindingType(next)
                  void loadBindingResources(next)
                }}
                width={280}
              />
            </div>
          </Field>
          <Field label={t('cloudflare.pages_settings.binding_name')} required>
            <Input
              value={bindingName}
              placeholder={t('cloudflare.pages_settings.binding_name_placeholder')}
              onChange={(event) => setBindingName(event.target.value)}
            />
          </Field>
          {bindingType !== 'ai' && (
            <Field label={t('cloudflare.pages_settings.binding_resource')} required>
              <div>
                <SelectMenu
                  label={t('cloudflare.pages_settings.binding_resource')}
                  value={bindingResource}
                  options={bindingOptions}
                  onChange={setBindingResource}
                  placeholder={t('cloudflare.pages_settings.binding_resource_placeholder')}
                  width={360}
                />
              </div>
            </Field>
          )}
          {r2Disabled && (
            <p role="status" className="text-[length:var(--text-11-5)] text-[var(--warning)]">
              {t('cloudflare.pages_settings.msg.r2_not_enabled')}
            </p>
          )}
        </div>
      </Dialog>

      <Dialog
        open={buildModal}
        onClose={() => setBuildModal(false)}
        title={t('cloudflare.pages_settings.trigger_build_title')}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setBuildModal(false)} disabled={saving}>
              {uiT('common.cancel')}
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void triggerBuild()}>
              {t('cloudflare.pages_settings.trigger_build')}
            </Button>
          </>
        )}
      >
        <Field label={t('cloudflare.pages_settings.branch')} hint={t('cloudflare.pages_settings.branch_hint')}>
          <Input
            value={buildBranch}
            className="font-mono text-[length:var(--text-11-5)]"
            onChange={(event) => setBuildBranch(event.target.value)}
          />
        </Field>
      </Dialog>

      <Modal
        open={logDeployment !== null}
        onClose={() => setLogDeployment(null)}
        title={t('cloudflare.pages_settings.build_logs_title', { id: logDeployment?.id ?? '' })}
        width={760}
      >
        {logLoading ? <LoadingBlock /> : logError ? (
          <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{logError}</p>
        ) : logLines.length === 0 ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('cloudflare.pages_settings.no_logs')}</p>
        ) : (
          <pre className="max-h-[60vh] overflow-auto rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-3 font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
            {logLines.map((line) => `${line.ts ? `[${line.ts}] ` : ''}${line.line}`).join('\n')}
          </pre>
        )}
      </Modal>
    </>);
}
