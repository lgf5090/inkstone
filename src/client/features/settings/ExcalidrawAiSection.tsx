/** Excalidraw AI provider, model, and connection test settings section. */
import { useId, useState } from 'react';
import { Check, Edit2, Sparkles, Zap } from 'lucide-react';
import { Button } from '../../components/primitives';
import { Input, SettingRow, Switch, useRovingRadio } from '../../components/form';
import { t } from '../../lib/i18n';
import type { ExcalidrawSettingsState } from '../excalidraw/excalidraw-settings-store';
import type { AIProvider, AIProviderConfig } from '../../lib/ai/types';
import type { MessageKey } from '../../lib/i18n';

const PROVIDER_INFO: Record<string, { name: string; typeDescKey: MessageKey; defaultBaseURL: string }> = {
  deepseek: {
    name: 'DeepSeek',
    typeDescKey: 'settings.excalidraw_provider_openai_compat',
    defaultBaseURL: 'https://api.deepseek.com',
  },
  openai: {
    name: 'OpenAI',
    typeDescKey: 'settings.excalidraw_provider_openai',
    defaultBaseURL: 'https://api.openai.com/v1',
  },
  anthropic: {
    name: 'Anthropic',
    typeDescKey: 'settings.excalidraw_provider_anthropic',
    defaultBaseURL: 'https://api.anthropic.com/v1',
  },
  google: {
    name: 'Google Gemini',
    typeDescKey: 'settings.excalidraw_provider_gemini',
    defaultBaseURL: 'https://generativelanguage.googleapis.com',
  },
  xai: {
    name: 'xAI',
    typeDescKey: 'settings.excalidraw_provider_xai',
    defaultBaseURL: 'https://api.x.ai/v1',
  },
};

export function ExcalidrawAiSection({ settings, update }: {
  settings: ExcalidrawSettingsState;
  update: ExcalidrawSettingsState['updateSettings'];
}) {
  const [editingProvider, setEditingProvider] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    loading: boolean;
    ok?: boolean;
    latencyMs?: number;
    error?: string;
  }>({ loading: false });

  const providerIds = Object.keys(PROVIDER_INFO);
  const providerLabelId = useId();
  const providerConfigId = `${providerLabelId}-config`;
  // The providers are cards with a badge and a status line, which a `Segmented` pill cannot draw, so
  // this group keeps its own elements and borrows its keyboard from the one implementation the
  // segmented control also uses.
  const providerRadios = useRovingRadio(providerIds, settings.aiDefaultProvider, (id) =>
    update({ aiDefaultProvider: id }),
  );

  const handleTestConnection = async () => {
    setTestResult({ loading: true });
    try {
      const res = await settings.testActiveConnection();
      setTestResult({
        loading: false,
        ok: res.ok,
        latencyMs: res.latencyMs,
        error: res.error,
      });
    } catch (err: unknown) {
      setTestResult({
        loading: false,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleProviderConfigChange = (
    providerId: string,
    field: keyof AIProviderConfig,
    value: string,
  ) => {
    const prev = settings.aiProviders[providerId] || {
      provider: 'openai-compatible' as AIProvider,
      baseURL: PROVIDER_INFO[providerId]?.defaultBaseURL || '',
      apiKey: '',
    };
    update({
      aiProviders: {
        ...settings.aiProviders,
        [providerId]: {
          ...prev,
          [field]: value,
        },
      },
    });
  };

  return (
        <section
          data-category-card="ai"
          className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Sparkles size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_ai')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_ai_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_ai_enabled')}
            description={t('settings.excalidraw_ai_enabled_desc')}
          >
            <Switch
              checked={settings.aiEnabled}
              onChange={(val) => update({ aiEnabled: val })}
              label={t('settings.excalidraw_ai_enabled')}
            />
          </SettingRow>

          {settings.aiEnabled && (
            <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-inset)]/40 p-4">
              <div className="flex items-center justify-between">
                <span
                  id={providerLabelId}
                  className="text-[length:var(--text-12-5)] font-medium text-[var(--text-secondary)]"
                >
                  {t('settings.excalidraw_ai_provider')}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={handleTestConnection}
                    disabled={testResult.loading}
                    className="h-7 text-xs"
                  >
                    <Zap size={13} className="mr-1" />
                    {testResult.loading
                      ? t('settings.excalidraw_ai_testing')
                      : t('settings.excalidraw_ai_test_conn')}
                  </Button>
                </div>
              </div>

              {testResult.ok !== undefined && !testResult.loading && (
                <div
                  className={`flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs ${
                    testResult.ok
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                      : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                  }`}
                >
                  {testResult.ok ? (
                    <>
                      <Check size={14} />
                      <span>
                        {t('settings.excalidraw_ai_test_success')} {t('settings.excalidraw_ai_latency', { ms: testResult.latencyMs ?? 0 })}
                      </span>
                    </>
                  ) : (
                    <span>
                      {t('settings.excalidraw_ai_test_failed')}: {testResult.error}
                    </span>
                  )}
                </div>
              )}

              {/*
                `aria-required-children` reads a radiogroup's owned children, so the group holds the
                mutually exclusive choices and nothing else: the per-provider edit control and its two
                fields sit beside it, labelled by the same heading rather than nested in it.
              */}
              <div
                role="radiogroup"
                aria-labelledby={providerLabelId}
                data-setting-title={t('settings.excalidraw_ai_provider')}
                className="space-y-2 pt-1"
              >
                {Object.entries(PROVIDER_INFO).map(([id, info], index) => {
                  const conf = settings.aiProviders[id];
                  const isSelected = settings.aiDefaultProvider === id;
                  const hasKey = Boolean(conf?.apiKey?.trim());

                  return (
                    <button
                      key={id}
                      ref={providerRadios.setItemRef(index)}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      tabIndex={providerRadios.tabIndexFor(index)}
                      onClick={() => update({ aiDefaultProvider: id })}
                      onKeyDown={providerRadios.keyHandlerFor(index)}
                      className={`w-full cursor-pointer rounded-xl border p-3 text-left transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                        isSelected
                          ? 'border-[var(--accent)] bg-[var(--bg-surface)] shadow-xs'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/60'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[length:var(--text-13)] text-[var(--text-primary)]">
                          {info.name}
                        </span>
                        {isSelected && (
                          <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[length:var(--text-10)] font-medium text-[var(--accent-on-soft)]">
                            {t('settings.excalidraw_current_default')}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {t('settings.excalidraw_type')}: {t(info.typeDescKey)} · {t('settings.excalidraw_api')}:{' '}
                        <span
                          className={hasKey ? 'text-emerald-600 font-medium' : 'text-rose-500 font-medium'}
                        >
                          {hasKey
                            ? t('settings.excalidraw_status_configured')
                            : t('settings.excalidraw_status_not_configured')}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div role="group" aria-labelledby={providerLabelId}>
                <div className="flex flex-wrap items-center gap-1.5">
                  {Object.entries(PROVIDER_INFO).map(([id, info]) => {
                    const isEditing = editingProvider === id;
                    return (
                      <Button
                        key={id}
                        size="sm"
                        variant={isEditing ? 'primary' : 'secondary'}
                        aria-label={`${t('settings.excalidraw_edit_provider')} ${info.name}`}
                        aria-expanded={isEditing}
                        aria-controls={providerConfigId}
                        onClick={() => setEditingProvider(isEditing ? null : id)}
                        className="h-7 text-xs"
                      >
                        <Edit2 size={13} className="mr-1" />
                        {info.name}
                      </Button>
                    );
                  })}
                </div>

                {/* One named region the five toggles write into. The region stays in the DOM even
                    when it holds nothing, so every `aria-controls` has something to point at; the
                    box it draws belongs to the content, so an empty region shows nothing. */}
                <div id={providerConfigId}>
                  {editingProvider && (
                    <div className="mt-3 space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)]/60 p-3">
                      <div>
                        <label className="block text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)] mb-1">
                          {t('settings.excalidraw_ai_base_url')}
                        </label>
                        <Input
                          value={
                            settings.aiProviders[editingProvider]?.baseURL ||
                            PROVIDER_INFO[editingProvider]!.defaultBaseURL
                          }
                          onChange={(e) =>
                            handleProviderConfigChange(editingProvider, 'baseURL', e.target.value)
                          }
                          placeholder={PROVIDER_INFO[editingProvider]!.defaultBaseURL}
                          className="text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)] mb-1">
                          {t('settings.excalidraw_ai_api_key')}
                        </label>
                        <Input
                          type="password"
                          value={settings.aiProviders[editingProvider]?.apiKey || ''}
                          onChange={(e) =>
                            handleProviderConfigChange(editingProvider, 'apiKey', e.target.value)
                          }
                          placeholder="sk-..."
                          className="text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-2 space-y-4">
                <div data-setting-title={t('settings.excalidraw_ai_model')}>
                  <label className="block text-[length:var(--text-12)] font-medium text-[var(--text-secondary)] mb-1">
                    {t('settings.excalidraw_ai_model')}
                  </label>
                  <Input
                    value={settings.aiDefaultTextModel}
                    onChange={(e) => update({ aiDefaultTextModel: e.target.value })}
                    placeholder="deepseek-flash"
                  />
                  <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                    {t('settings.excalidraw_ai_model_desc')}
                  </p>
                </div>

                <div data-setting-title={t('settings.excalidraw_ai_image_model')}>
                  <label className="block text-[length:var(--text-12)] font-medium text-[var(--text-secondary)] mb-1">
                    {t('settings.excalidraw_ai_image_model')}
                  </label>
                  <Input
                    value={settings.aiDefaultImageModel}
                    onChange={(e) => update({ aiDefaultImageModel: e.target.value })}
                    placeholder="deepseek-flash"
                  />
                  <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                    {t('settings.excalidraw_ai_image_model_desc')}
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[length:var(--text-12)] font-medium text-[var(--text-secondary)] mb-1">
                      {t('settings.excalidraw_ai_max_outgoing')}
                    </label>
                    <Input
                      type="number"
                      value={settings.aiMaxOutgoingTokens || 0}
                      onChange={(e) => update({ aiMaxOutgoingTokens: Number(e.target.value) || 0 })}
                    />
                    <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {t('settings.excalidraw_ai_max_outgoing_desc')}
                    </p>
                  </div>
                  <div>
                    <label className="block text-[length:var(--text-12)] font-medium text-[var(--text-secondary)] mb-1">
                      {t('settings.excalidraw_ai_max_response')}
                    </label>
                    <Input
                      type="number"
                      value={settings.aiMaxResponseTokens || 0}
                      onChange={(e) => update({ aiMaxResponseTokens: Number(e.target.value) || 0 })}
                    />
                    <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {t('settings.excalidraw_ai_max_response_desc')}
                    </p>
                  </div>
                </div>

                <SettingRow
                  title={t('settings.excalidraw_ai_verbose_logging')}
                  description={t('settings.excalidraw_ai_verbose_logging_desc')}
                >
                  <Switch
                    checked={settings.aiVerboseLogging}
                    onChange={(val) => update({ aiVerboseLogging: val })}
                    label={t('settings.excalidraw_ai_verbose_logging')}
                  />
                </SettingRow>
              </div>
            </div>
          )}
        </section>
  );
}
