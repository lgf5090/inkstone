/** Worker settings drawer dialogs for variables, bulk import, domains, and routes. */
import { Field, Input, Segmented, Textarea } from '../../../../components/form'
import { Badge, Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import type { ZoneOption } from '../../api/workers'
import { useCfT } from '../../i18n'
import { ModalShell, type SecretForm } from './worker-settings-support'

export function WorkerSecretModal({ open, editing, form, saving, onClose, onSave, onChange }: {
  open: boolean
  editing: boolean
  form: SecretForm
  saving: boolean
  onClose: () => void
  onSave: () => void
  onChange: (updater: (form: SecretForm) => SecretForm) => void
}) {
  const t = useCfT()
  return (
    <ModalShell
    open={open}
    title={editing ? t('cloudflare.worker_settings.edit_var') : t('cloudflare.worker_settings.add_var')}
    onClose={() => onClose()}
    footer={(
      <>
        <Button variant="secondary" onClick={() => onClose()} disabled={saving}>
          {uiT('common.cancel')}
        </Button>
        <Button variant="primary" loading={saving} onClick={() => onSave()}>
          {uiT('common.save')}
        </Button>
      </>
    )}
  >
    <div className="space-y-3">
      <Field label={t('cloudflare.worker_settings.secret_name')} required>
        <Input
          value={form.name}
          disabled={editing}
          placeholder={t('cloudflare.worker_settings.secret_name_placeholder')}
          onChange={(event) => onChange((form) => ({ ...form, name: event.target.value }))}
        />
      </Field>
      <Field label={t('cloudflare.worker_settings.secret_type')}>
        <Segmented
          value={form.type}
          options={[
            { value: 'plain_text', label: t('cloudflare.workers.env_vars.plain_label') },
            { value: 'secret_text', label: t('cloudflare.worker_settings.secret_text_label') },
          ]}
          onChange={(next) => onChange((form) => ({ ...form, type: next }))}
          disabled={editing}
          label={t('cloudflare.worker_settings.secret_type')}
        />
      </Field>
      <Field label={t('cloudflare.worker_settings.var_value_label')}>
        <Input
          value={form.value}
          type={form.type === 'secret_text' ? 'password' : 'text'}
          placeholder={t('cloudflare.worker_settings.var_value_placeholder')}
          onChange={(event) => onChange((form) => ({ ...form, value: event.target.value }))}
        />
      </Field>
    </div>
  </ModalShell>
  )
}

export function WorkerBulkSecretModal({ open, text, saving, onClose, onSubmit, onTextChange }: {
  open: boolean
  text: string
  saving: boolean
  onClose: () => void
  onSubmit: () => void
  onTextChange: (value: string) => void
}) {
  const t = useCfT()
  return (
    <ModalShell
    open={open}
    title={t('cloudflare.worker_settings.bulk_import')}
    onClose={() => onClose()}
    footer={(
      <>
        <Button variant="secondary" onClick={() => onClose()} disabled={saving}>
          {uiT('common.cancel')}
        </Button>
        <Button variant="primary" loading={saving} onClick={() => onSubmit()}>
          {t('cloudflare.worker_settings.bulk_import_submit')}
        </Button>
      </>
    )}
  >
    <div className="space-y-3">
      <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
        {t('cloudflare.worker_settings.bulk_import_hint')}
      </p>
      <Field label={t('cloudflare.worker_settings.bulk_import')}>
        <Textarea
          rows={10}
          value={text}
          placeholder={t('cloudflare.worker_settings.bulk_import_placeholder')}
          onChange={(event) => onTextChange(event.target.value)}
        />
      </Field>
    </div>
  </ModalShell>
  )
}

export function WorkerDomainModal({ open, zone, sub, environment, zoneOptions, saving, onClose, onSave, onZoneChange, onSubChange, onEnvironmentChange }: {
  open: boolean
  zone: string
  sub: string
  environment: string
  zoneOptions: Array<{ value: string; label: string }>
  saving: boolean
  onClose: () => void
  onSave: () => void
  onZoneChange: (value: string) => void
  onSubChange: (value: string) => void
  onEnvironmentChange: (value: string) => void
}) {
  const t = useCfT()
  return (
    <ModalShell
    open={open}
    title={t('cloudflare.worker_settings.domain_modal_title')}
    onClose={() => onClose()}
    footer={(
      <>
        <Button variant="secondary" onClick={() => onClose()} disabled={saving}>
          {uiT('common.cancel')}
        </Button>
        <Button variant="primary" loading={saving} onClick={() => onSave()}>
          {uiT('common.save')}
        </Button>
      </>
    )}
  >
    <div className="space-y-3">
      <Field label={t('cloudflare.worker_settings.domain')} required>
        <div>
          <SelectMenu
            label={t('cloudflare.worker_settings.domain')}
            value={zone}
            options={zoneOptions}
            onChange={onZoneChange}
            placeholder={t('cloudflare.worker_settings.domain_placeholder')}
            width={360}
          />
        </div>
      </Field>
      {zone && (
        <Field label={t('cloudflare.worker_settings.domain_subdomain')}>
          <div className="flex gap-2">
            <Input
              value={sub}
              placeholder={t('cloudflare.worker_settings.domain_subdomain_placeholder')}
              onChange={(event) => onSubChange(event.target.value)}
            />
            <Input value={`.${zone}`} disabled className="w-2/5" />
          </div>
        </Field>
      )}
      {zone && (
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {t('cloudflare.worker_settings.preview')}: <Badge tone="accent" className="font-mono">{sub.trim() ? `${sub.trim()}.${zone}` : zone}</Badge>
        </p>
      )}
      <Field label={t('cloudflare.worker_settings.environment')}>
        <Segmented
          value={environment}
          options={[
            { value: 'production', label: 'production' },
            { value: 'staging', label: 'staging' },
          ]}
          onChange={onEnvironmentChange}
          label={t('cloudflare.worker_settings.environment')}
        />
      </Field>
    </div>
  </ModalShell>
  )
}

export function WorkerRouteModal({ open, form, zones, zoneOptions, saving, onClose, onSave, onFormChange }: {
  open: boolean
  form: { zoneId: string; pattern: string }
  zones: ZoneOption[]
  zoneOptions: Array<{ value: string; label: string }>
  saving: boolean
  onClose: () => void
  onSave: () => void
  onFormChange: (updater: (form: { zoneId: string; pattern: string }) => { zoneId: string; pattern: string }) => void
}) {
  const t = useCfT()
  return (
    <ModalShell
    open={open}
    title={t('cloudflare.worker_settings.route_modal_title')}
    onClose={() => onClose()}
    footer={(
      <>
        <Button variant="secondary" onClick={() => onClose()} disabled={saving}>
          {uiT('common.cancel')}
        </Button>
        <Button variant="primary" loading={saving} onClick={() => onSave()}>
          {uiT('common.save')}
        </Button>
      </>
    )}
  >
    <div className="space-y-3">
      <Field label={t('cloudflare.worker_settings.select_zone')} required>
        <div>
          <SelectMenu
            label={t('cloudflare.worker_settings.select_zone')}
            value={form.zoneId}
            options={zoneOptions}
            onChange={(value) => onFormChange((form) => {
              const zone = zones.find((item) => item.id === value)
              return {
                ...form,
                zoneId: value,
                pattern: form.pattern || (zone ? `${zone.name}/*` : ''),
              }
            })}
            placeholder={t('cloudflare.worker_settings.select_zone')}
            width={360}
          />
        </div>
      </Field>
      <Field label={t('cloudflare.worker_settings.pattern')} required>
        <Input
          value={form.pattern}
          placeholder={t('cloudflare.worker_settings.pattern')}
          onChange={(event) => onFormChange((form) => ({ ...form, pattern: event.target.value }))}
        />
      </Field>
    </div>
  </ModalShell>
  )
}

