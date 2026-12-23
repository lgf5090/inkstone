import { useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, Download, Eye, EyeOff, Globe, Plus, Trash2, Upload } from 'lucide-react'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import type { EnvVariable, Environment } from '@shared/development/api-tester/types'
import { Modal, confirm } from '../../../../components/overlay'
import { Button, IconButton } from '../../../../components/primitives'
import { Checkbox, Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { useUi } from '../../../../store/ui'
import { datedJsonName, downloadJson } from '../lib/download'
import { environmentToExport, parseEnvironmentImport } from '../lib/environment-io'
import { useApiTesterStore } from '../store'

const GLOBAL = '__global__'
const COLLECTION = '__collection__'
const VARIABLE_GRID =
  'grid grid-cols-[15px_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_96px] items-center gap-1.5'

function VariableRow({
  variable,
  onChange,
  onRemove,
  position,
}: {
  variable: EnvVariable
  onChange: (patch: Partial<EnvVariable>) => void
  onRemove: () => void
  /** Where this row sits, so its controls are named apart from every other row's. */
  position: number
}) {
  const [revealed, setRevealed] = useState(false)
  const name = variable.key || String(position)
  return (
    <div className={VARIABLE_GRID}>
      <Checkbox checked={variable.enabled} onChange={(next) => onChange({ enabled: next })} ariaLabel={`${t('development.apitester.enabled')} ${position}`} className="shrink-0" />
      <Input
        value={variable.key}
        onChange={(event) => onChange({ key: event.target.value })}
        placeholder={t('development.apitester.var_name_placeholder')}
        aria-label={`${t('development.apitester.variable_name')} ${position}`}
        density="sm"
        className="min-w-0 flex-1 font-mono text-[length:var(--text-11-5)]"
      />
      <Input
        value={variable.initialValue ?? ''}
        onChange={(event) => onChange({ initialValue: event.target.value })}
        placeholder={t('development.apitester.variable_initial_value')}
        aria-label={`${t('development.apitester.variable_initial_value')} ${position}`}
        density="sm"
        className="min-w-0 flex-1 font-mono text-[length:var(--text-11-5)]"
      />
      <Input
        value={variable.value}
        type={variable.secret && !revealed ? 'password' : 'text'}
        onChange={(event) => onChange({ value: event.target.value })}
        placeholder={t('development.apitester.var_value_placeholder')}
        aria-label={`${t('development.apitester.variable_value')} ${position}`}
        density="sm"
        className="min-w-0 flex-1 font-mono text-[length:var(--text-11-5)]"
      />
      <div className="flex w-[96px] items-center justify-end gap-1">
        <IconButton
          label={t(
            variable.secret ? 'development.apitester.unmark_sensitive' : 'development.apitester.mark_sensitive',
            { name },
          )}
          size="sm"
          onClick={() => onChange({ secret: variable.secret ? undefined : true })}
          className={cn(variable.secret && 'text-[var(--warning)]')}
        >
          {variable.secret ? <EyeOff size={13} /> : <Eye size={13} />}
        </IconButton>
        {variable.secret && (
          <IconButton
            label={t(
              revealed ? 'development.apitester.hide_value' : 'development.apitester.reveal_value',
              { name },
            )}
            size="sm"
            onClick={() => setRevealed((value) => !value)}
          >
            {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
          </IconButton>
        )}
        <IconButton label={t('development.apitester.delete')} size="sm" onClick={onRemove} className="text-[var(--text-tertiary)] hover:text-[var(--danger)]">
          <Trash2 size={13} />
        </IconButton>
      </div>
    </div>
  )
}

function VariableEditor({
  variables,
  onChange,
}: {
  variables: EnvVariable[]
  onChange: (variables: EnvVariable[]) => void
}) {
  return (
    <div className="space-y-1 p-2">
      <div className={`${VARIABLE_GRID} text-[length:var(--text-10-5)] text-[var(--text-quaternary)]`}>
        <span aria-hidden="true" />
        <span className="min-w-0 truncate">{t('development.apitester.variable_name')}</span>
        <span className="min-w-0 truncate">{t('development.apitester.variable_initial_value')}</span>
        <span className="min-w-0 truncate">{t('development.apitester.variable_value')}</span>
        <span aria-hidden="true" />
      </div>
      <p className="px-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
        {t('development.apitester.variable_empty_fallback_hint')}
      </p>
      {variables.map((variable, index) => (
        <VariableRow
          key={variable.id}
          variable={variable}
          position={index + 1}
          onChange={(patch) => onChange(variables.map((entry) => (entry.id === variable.id ? { ...entry, ...patch } : entry)))}
          onRemove={() => onChange(variables.filter((entry) => entry.id !== variable.id))}
        />
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="gap-1 text-[length:var(--text-11-5)]"
        onClick={() => onChange([...variables, { id: newApiTesterId(), key: '', value: '', enabled: true }])}
      >
        <Plus size={13} /> {t('development.apitester.add_variable')}
      </Button>
    </div>
  )
}

export function EnvironmentDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const environments = useApiTesterStore((s) => s.state.environments)
  const activeEnvId = useApiTesterStore((s) => s.state.activeEnvId)
  const globalVariables = useApiTesterStore((s) => s.state.globalVariables)
  const collectionVariables = useApiTesterStore((s) => s.state.collectionVariables)
  const updateEnvironment = useApiTesterStore((s) => s.updateEnvironment)
  const addEnvironment = useApiTesterStore((s) => s.addEnvironment)
  const deleteEnvironment = useApiTesterStore((s) => s.deleteEnvironment)
  const setActiveEnvironment = useApiTesterStore((s) => s.setActiveEnvironment)
  const setGlobalVariables = useApiTesterStore((s) => s.setGlobalVariables)
  const setCollectionVariables = useApiTesterStore((s) => s.setCollectionVariables)
  const [selectedId, setSelectedId] = useState<string>(GLOBAL)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setSelectedId(activeEnvId ?? environments[0]?.id ?? GLOBAL)
    // Opening the dialog starts on the active environment; later environment edits must not steal
    // the selection back from a newly created one.
  }, [open])

  const selected = useMemo(() => environments.find((environment) => environment.id === selectedId), [environments, selectedId])
  const isGlobal = selectedId === GLOBAL
  const isCollection = selectedId === COLLECTION

  const importEnvironment = async (file: File) => {
    const parsed = parseEnvironmentImport(await file.text())
    if (!parsed) {
      useUi.getState().toast({ title: t('development.apitester.env_import_failed'), tone: 'danger' })
      return
    }
    const id = addEnvironment(parsed.name)
    updateEnvironment(id, { variables: parsed.variables })
    setSelectedId(id)
  }

  const exportEnvironment = (environment: Environment) => {
    const safeName = environment.name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'environment'
    downloadJson(datedJsonName(`api-tester-env-${safeName}`), environmentToExport(environment))
  }

  const removeEnvironment = async (environment: Environment) => {
    const ok = await confirm({
      title: t('development.apitester.delete_environment_title'),
      description: t('development.apitester.delete_environment_confirm', { name: environment.name }),
      tone: 'danger',
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
    })
    if (ok) deleteEnvironment(environment.id)
  }

  return (
    <Modal open={open} onClose={onClose} title={t('development.apitester.env_dialog_title')} description={t('development.apitester.env_dialog_desc')} width={760}>
      <div className="flex min-h-[360px] flex-col gap-2 sm:flex-row">
        <div className="flex w-full shrink-0 flex-col border-b border-[var(--border-subtle)] pb-2 sm:w-56 sm:border-r sm:border-b-0 sm:pr-2 sm:pb-0">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]">{t('development.apitester.environments')}</span>
            <div className="flex items-center gap-1">
              <IconButton label={t('development.apitester.env_import')} size="sm" onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} />
              </IconButton>
              <IconButton label={t('development.apitester.new_env')} size="sm" onClick={() => setSelectedId(addEnvironment(`${t('development.apitester.new_env')} ${environments.length + 1}`))}>
                <Plus size={14} />
              </IconButton>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void importEnvironment(file).catch((error: unknown) => {
                  console.warn('[inkstone] API Tester environment import failed', error)
                  useUi.getState().toast({ title: t('development.apitester.env_import_failed'), tone: 'danger' })
                })
              }}
            />
          </div>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            <button
              type="button"
              onClick={() => setSelectedId(GLOBAL)}
              className={cn('flex w-full items-center gap-1.5 rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-12)]', isGlobal ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}
            >
              <Globe size={13} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('development.apitester.global_variables')}</span>
              <span className="ml-auto text-[length:var(--text-10)] text-[var(--text-quaternary)]">{globalVariables.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedId(COLLECTION)}
              className={cn('flex w-full items-center gap-1.5 rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-12)]', isCollection ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}
            >
              <Boxes size={13} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('development.apitester.collection_variables')}</span>
              <span className="ml-auto text-[length:var(--text-10)] text-[var(--text-quaternary)]">{collectionVariables.length}</span>
            </button>
            {environments.map((environment) => (
              <button
                key={environment.id}
                type="button"
                onClick={() => setSelectedId(environment.id)}
                className={cn('flex w-full items-center gap-1.5 rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-12)]', selectedId === environment.id ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}
              >
                <span className={cn('size-2 shrink-0 rounded-full', activeEnvId === environment.id ? 'bg-[var(--success)]' : 'bg-[var(--text-quaternary)]/40')} />
                <span className="truncate">{environment.name}</span>
              </button>
            ))}
            {environments.length === 0 && <p className="px-2 py-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.apitester.no_env_hint')}</p>}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          {isGlobal ? (
            <>
              <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-2 py-1.5">
                <Globe size={14} className="text-[var(--accent)]" />
                <span className="flex-1 text-[length:var(--text-12)] font-medium">{t('development.apitester.global_variables')}</span>
                <span className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('development.apitester.global_vars_hint')}</span>
              </div>
              <VariableEditor variables={globalVariables} onChange={setGlobalVariables} />
            </>
          ) : isCollection ? (
            <>
              <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-2 py-1.5">
                <Boxes size={14} className="text-[var(--accent)]" />
                <span className="flex-1 text-[length:var(--text-12)] font-medium">{t('development.apitester.collection_variables')}</span>
                <span className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('development.apitester.collection_vars_hint')}</span>
              </div>
              <VariableEditor variables={collectionVariables} onChange={setCollectionVariables} />
            </>
          ) : selected ? (
            <>
              <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-2 py-1.5">
                <Input
                  value={selected.name}
                  onChange={(event) => updateEnvironment(selected.id, { name: event.target.value })}
                  aria-label={t('development.apitester.environments')}
                  density="sm"
                  className="min-w-0 flex-1 text-[length:var(--text-12)]"
                />
                <Button size="sm" variant={activeEnvId === selected.id ? 'secondary' : 'ghost'} onClick={() => setActiveEnvironment(activeEnvId === selected.id ? null : selected.id)}>
                  {activeEnvId === selected.id ? t('development.apitester.active') : t('development.apitester.set_active')}
                </Button>
                <IconButton label={t('development.apitester.env_export')} size="sm" onClick={() => exportEnvironment(selected)}>
                  <Download size={14} />
                </IconButton>
                <IconButton label={t('development.apitester.delete')} size="sm" onClick={() => void removeEnvironment(selected)} className="text-[var(--text-tertiary)] hover:text-[var(--danger)]">
                  <Trash2 size={14} />
                </IconButton>
              </div>
              <VariableEditor variables={selected.variables} onChange={(variables) => updateEnvironment(selected.id, { variables })} />
            </>
          ) : (
            <div className="flex h-full items-center justify-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.apitester.new_or_select_env')}</div>
          )}
        </div>
      </div>
    </Modal>
  )
}
