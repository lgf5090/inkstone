/** Assistant model settings tab. */
/**
 * The model tab: which provider answers, and which of its models are on.
 *
 * The provider rows and the add-provider form are one surface, because the form is how a provider
 * arrives — including the question it asks the vendor before anything is saved, so the ids it stores are
 * the ones that key can really call rather than a preset's guess.
 */
import { useEffect, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { type AssistantModel, type AssistantProvider, type AssistantSettings } from '@shared/assistant'

import { ModelEditorDialog } from './ModelEditorDialog'
import { ModelPickerDialog } from './ModelPickerDialog'

import { t, type MessageKey } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { Field, Input, Select, SettingRow, Switch, Textarea } from '../../components/form'

import { useUi } from '../../store/ui'
import { useAssistant } from './assistant-store'
import { Group, modelOptionLabel } from './assistant-settings-shared'

import { ProviderCard } from './AssistantModelList'
import { ModelForm, ProviderForm } from './AssistantProviderForm'

export { ProviderForm } from './AssistantProviderForm'

export function ModelTab({ settings }: { settings: AssistantSettings }) {
  const providers = useAssistant((state) => state.providers)
  const models = useAssistant((state) => state.models)
  const saveSettings = useAssistant((state) => state.saveSettings)
  const addModel = useAssistant((state) => state.addModel)
  const updateModel = useAssistant((state) => state.updateModel)
  const toast = useUi((state) => state.toast)
  const [addingProvider, setAddingProvider] = useState(false)
  const [addingModel, setAddingModel] = useState<AssistantProvider | null>(null)
  const [picking, setPicking] = useState<AssistantProvider | null>(null)
  const [editingProvider, setEditingProvider] = useState<AssistantProvider | null>(null)
  const [editing, setEditing] = useState<AssistantModel | null>(null)
  const [titlePrompt, setTitlePrompt] = useState(settings.titlePrompt)
  useEffect(() => setTitlePrompt(settings.titlePrompt), [settings.titlePrompt])
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(Math.round(settings.requestTimeoutMs / 1000)))
  useEffect(() => setTimeoutSeconds(String(Math.round(settings.requestTimeoutMs / 1000))), [settings.requestTimeoutMs])
  const chatModels = useMemo(
    () => models.filter((model) => model.enabled && model.purpose === 'chat'),
    [models],
  )
  const timeoutNumber = Number(timeoutSeconds)
  const timeoutValid = Number.isFinite(timeoutNumber) && timeoutNumber >= 5 && timeoutNumber <= 300

  const byProvider = useMemo(() => providers.map((provider) => ({
    provider,
    models: models.filter((model) => model.providerId === provider.id),
  })), [providers, models])

  return (
    <>
      <Group title={t('assistant.settings.providers')}>
        {providers.length === 0 && (
          <div className="flex flex-col items-start gap-2 py-3">
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('assistant.settings.no_providers')}</p>
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus size={14} />}
              onClick={() => setAddingProvider(true)}
            >
              {t('assistant.settings.add_first_provider' as MessageKey)}
            </Button>
          </div>
        )}
        {byProvider.map(({ provider, models: list }) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            models={list}
            activeModelId={settings.activeModelId}
            onEditProvider={setEditingProvider}
            onPickModels={setPicking}
            onAddModel={setAddingModel}
            onEditModel={setEditing}
          />
        ))}
              {editing && (
                <ModelEditorDialog
                  model={editing}
                  provider={providers.find((entry) => entry.id === editing.providerId) ?? null}
                  models={models}
                  limits={settings.limits}
                  timezone={settings.timezone}
                  onClose={() => setEditing(null)}
                  onSave={(draft, report) => updateModel(editing.id, draft, report)}
                />
              )}
        <div className="flex justify-end py-2.5">
          <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setAddingProvider(true)}>
            {t('assistant.settings.add_provider')}
          </Button>
        </div>
      </Group>

      <Group title={t('assistant.settings.defaults')}>
        <SettingRow title={t('assistant.settings.default_chat_model')} description={t('assistant.settings.default_chat_model_hint')}>
          <Select
            aria-label={t('assistant.settings.default_chat_model')}
            value={settings.activeModelId ?? ''}
            onChange={(event) => void saveSettings({ activeModelId: event.target.value || null })}
          >
            <option value="">{t('assistant.settings.model_none_selected')}</option>
            {chatModels.map((model) => <option key={model.id} value={model.id}>{modelOptionLabel(model, chatModels, providers)}</option>)}
          </Select>
        </SettingRow>
        <SettingRow title={t('assistant.settings.naming_model')} description={t('assistant.settings.naming_model_hint')}>
          <Select
            aria-label={t('assistant.settings.naming_model')}
            value={settings.namingModelId ?? ''}
            onChange={(event) => void saveSettings({ namingModelId: event.target.value || null })}
          >
            <option value="">{t('assistant.settings.naming_model_follow')}</option>
            {chatModels.map((model) => <option key={model.id} value={model.id}>{modelOptionLabel(model, chatModels, providers)}</option>)}
          </Select>
        </SettingRow>
        <SettingRow title={t('assistant.settings.auto_recover')} description={t('assistant.settings.auto_recover_hint')}>
          <Switch
            checked={settings.autoRecover}
            label={t('assistant.settings.auto_recover')}
            onChange={(autoRecover) => void saveSettings({ autoRecover })}
          />
        </SettingRow>
        <SettingRow title={t('assistant.settings.request_timeout')} description={t('assistant.settings.request_timeout_hint')}>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault()
              if (timeoutValid) void saveSettings({ requestTimeoutMs: Math.round(timeoutNumber * 1000) })
            }}
          >
            <Input
              aria-label={t('assistant.settings.request_timeout')}
              type="number"
              min={5}
              max={300}
              value={timeoutSeconds}
              onChange={(event) => setTimeoutSeconds(event.target.value)}
              className="h-8 w-20 text-[length:var(--text-12)]"
              invalid={!timeoutValid}
            />
            <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.settings.seconds')}</span>
            <Button type="submit" size="sm" variant="secondary" disabled={!timeoutValid || Math.round(timeoutNumber * 1000) === settings.requestTimeoutMs}>
              {t('common.save')}
            </Button>
          </form>
        </SettingRow>
        <div className="py-2.5">
          <Field label={t('assistant.settings.title_prompt')} hint={t('assistant.settings.title_prompt_hint')}>
            <Textarea
              value={titlePrompt}
              maxLength={4000}
              rows={3}
              onChange={(event) => setTitlePrompt(event.target.value)}
              placeholder={t('assistant.settings.title_prompt_placeholder')}
            />
          </Field>
          <div className="mt-1.5 flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              disabled={titlePrompt === settings.titlePrompt}
              onClick={() => void saveSettings({ titlePrompt })}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Group>

      <Group title={t('assistant.settings.mode')}>
        <SettingRow title={t('assistant.settings.offline')} description={t('assistant.settings.offline_hint')}>
          <Switch checked={settings.offlineMode} onChange={(value) => void saveSettings({ offlineMode: value })} label={t('assistant.settings.offline')} />
        </SettingRow>
      </Group>

      <ProviderForm
        open={addingProvider}
        onClose={() => setAddingProvider(false)}
        // The preset's ids are a guess about the account; opening the listing right after saving is what
        // turns that guess into the ids the key can really call.
        onCreated={(provider) => setPicking(provider)}
      />
      <ProviderForm open={Boolean(editingProvider)} provider={editingProvider} onClose={() => setEditingProvider(null)} />
      <ModelForm provider={addingModel} onClose={() => setAddingModel(null)} onAdd={addModel} />
      {picking && (
        <ModelPickerDialog
          provider={picking}
          onSynced={({ added, removed }) => {
            // One line either way: the two numbers are the same save, and the reader asked for a set, not
            // for two operations.
            if (added && removed) toast({ title: t('assistant.picker.synced', { added, removed }) })
            else if (added) toast({ title: t('assistant.picker.added', { count: added }) })
            else if (removed) toast({ title: t('assistant.picker.removed', { count: removed }) })
          }}
          onClose={() => setPicking(null)}
          onCustom={() => {
            // The manual form is the other way in, and the picker has to be out of its way first.
            const target = picking
            setPicking(null)
            setAddingModel(target)
          }}
        />
      )}
    </>
  )
}
