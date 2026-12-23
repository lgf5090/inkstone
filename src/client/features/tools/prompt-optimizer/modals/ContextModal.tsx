/**
 * Saved conversation contexts for the multi-message workspace.
 */

import { useEffect, useMemo, useState } from 'react'
import { Copy, Eye, FolderOpen, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button, IconButton, Spinner } from '../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Modal, confirm } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { errorText } from '../prompt-optimizer-store-support'
import { usePromptOptimizerStore } from '../store'
import type { ContextPackage } from '@shared/tools/prompt-optimizer/types'

export function ContextModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const workspace = usePromptOptimizerStore((s) => s.workspace)
  const draft = usePromptOptimizerStore((s) => s.drafts[workspace])
  const variables = usePromptOptimizerStore((s) => s.variables)
  const contexts = usePromptOptimizerStore((s) => s.contexts)
  const refreshContexts = usePromptOptimizerStore((s) => s.refreshContexts)
  const saveContextAction = usePromptOptimizerStore((s) => s.saveContext)
  const deleteContextAction = usePromptOptimizerStore((s) => s.deleteContext)
  const updateDraft = usePromptOptimizerStore((s) => s.updateDraft)
  const setWorkspace = usePromptOptimizerStore((s) => s.setWorkspace)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<ContextPackage | null>(null)
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<'system' | 'user'>(workspace === 'pro_variable' ? 'user' : 'system')
  const [tags, setTags] = useState('')
  const [description, setDescription] = useState('')
  const [query, setQuery] = useState('')
  const [modeFilter, setModeFilter] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const filteredContexts = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return contexts.filter((context) => {
      if (modeFilter && context.mode !== modeFilter) return false
      if (!needle) return true
      return context.title.toLowerCase().includes(needle)
        || context.description.toLowerCase().includes(needle)
        || context.tags.some((tag) => tag.toLowerCase().includes(needle))
    })
  }, [contexts, query, modeFilter])

  const resetForm = (nextMode: 'system' | 'user') => {
    setEditing(null)
    setTitle('')
    setMode(nextMode)
    setTags('')
    setDescription('')
    setError('')
  }

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      await refreshContexts()
    } catch (loadError) {
      setError(errorText(loadError))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (open) {
      resetForm(workspace === 'pro_variable' ? 'user' : 'system')
      void load()
    }
  }, [open, workspace])

  const startEdit = (context: ContextPackage) => {
    setEditing(context)
    setTitle(context.title)
    setMode(context.mode)
    setTags(context.tags.join(', '))
    setDescription(context.description)
    setError('')
  }

  const save = async () => {
    if (!title.trim()) return
    setSaving(true)
    setError('')
    const parsedTags = tags.split(',').map((tag) => tag.trim()).filter(Boolean)
    const input = editing
      ? {
          title: title.trim(),
          mode,
          messages: editing.messages,
          variables: editing.variables,
          tools: editing.tools,
          tags: parsedTags,
          description: description.trim(),
        }
      : {
          title: title.trim(),
          mode,
          messages: draft.messages,
          variables: Object.fromEntries(variables.map((variable) => [variable.name, variable.value])),
          tools: draft.tools,
          tags: parsedTags,
          description: description.trim(),
        }
    const ok = await saveContextAction(input, editing?.id)
    setSaving(false)
    if (ok) resetForm(workspace === 'pro_variable' ? 'user' : 'system')
  }

  const duplicate = async (context: ContextPackage) => {
    setError('')
    const ok = await saveContextAction({
      title: `${context.title} ${t('tools.prompt_optimizer.workspace.context_copy_suffix')}`.slice(0, 200),
      mode: context.mode,
      messages: context.messages,
      variables: context.variables,
      tools: context.tools,
      tags: context.tags,
      description: context.description,
    })
    if (!ok) setError(t('tools.prompt_optimizer.errors.save_failed').replace('{message}', t('tools.prompt_optimizer.workspace.context_title')))
  }

  const use = async (context: ContextPackage) => {
    // The package records which conversation family it came from; restore that workspace before
    // applying its messages, otherwise a user-mode package lands in the system workspace.
    const target = context.mode === 'user' ? 'pro_variable' : 'pro_multi'
    if (target !== usePromptOptimizerStore.getState().workspace) await setWorkspace(target)
    updateDraft({ messages: context.messages, tools: context.tools, selectedMessageId: context.messages[0]?.id ?? '' })
    if (Object.keys(context.variables).length) {
      // A context carries variable overrides; apply them in memory so optimization uses them without
      // overwriting the user's saved global values.
      usePromptOptimizerStore.setState((state) => ({
        variables: state.variables.map((variable) => (
          context.variables[variable.name] !== undefined ? { ...variable, value: context.variables[variable.name]! } : variable
        )),
      }))
    }
    onClose()
  }

  const remove = async (context: ContextPackage) => {
    const ok = await confirm({
      title: t('tools.prompt_optimizer.workspace.context_delete_confirm').replace('{title}', context.title),
      tone: 'danger',
    })
    if (!ok) return
    const removed = await deleteContextAction(context.id)
    if (removed && editing?.id === context.id) resetForm(workspace === 'pro_variable' ? 'user' : 'system')
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.prompt_optimizer.workspace.contexts')}
      width={620}
      footer={<Button variant="ghost" onClick={onClose}>{t('tools.prompt_optimizer.common.close')}</Button>}
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-end gap-2">
          <Field label={t('tools.prompt_optimizer.workspace.context_title')}>
            <Input value={title} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Button variant="secondary" loading={saving} onClick={() => void save()} disabled={!title.trim() || saving}>
            <Plus size={13} />
            {editing ? t('tools.prompt_optimizer.common.save') : t('tools.prompt_optimizer.workspace.save_context')}
          </Button>
          {editing && (
            <Button variant="ghost" onClick={() => resetForm(workspace === 'pro_variable' ? 'user' : 'system')}>
              {t('tools.prompt_optimizer.common.cancel')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={t('tools.prompt_optimizer.workspace.context_search')}
            placeholder={t('tools.prompt_optimizer.workspace.context_search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-[160px] flex-1"
          />
          <SelectMenu
            label={t('tools.prompt_optimizer.workspace.context_filter_mode')}
            value={modeFilter}
            options={[
              { value: '', label: t('tools.prompt_optimizer.workspace.context_filter_all') },
              { value: 'system', label: t('tools.prompt_optimizer.workspace.context_mode_system') },
              { value: 'user', label: t('tools.prompt_optimizer.workspace.context_mode_user') },
            ]}
            onChange={setModeFilter}
            width={180}
            size="sm"
          />
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('tools.prompt_optimizer.workspace.context_count').replace('{count}', String(filteredContexts.length))}
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <SelectMenu
            label={t('tools.prompt_optimizer.workspace.context_mode')}
            value={mode}
            options={[
              { value: 'system', label: t('tools.prompt_optimizer.workspace.context_mode_system') },
              { value: 'user', label: t('tools.prompt_optimizer.workspace.context_mode_user') },
            ]}
            onChange={(value) => setMode(value === 'user' ? 'user' : 'system')}
            width={240}
          />
          <Field label={t('tools.prompt_optimizer.workspace.context_tags')}>
            <Input value={tags} onChange={(event) => setTags(event.target.value)} />
          </Field>
        </div>
        <Field label={t('tools.prompt_optimizer.workspace.context_description')}>
          <Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} />
        </Field>
        {error && (
          <div role="alert" className="flex items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-danger)]">
            <span>{error}</span>
            {!loading && (
              <Button variant="ghost" size="sm" onClick={() => void load()}>
                {t('tools.prompt_optimizer.common.reload')}
              </Button>
            )}
          </div>
        )}
        {loading ? (
          <div className="flex justify-center py-6"><Spinner size={16} /></div>
        ) : filteredContexts.length === 0 ? (
          <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('tools.prompt_optimizer.workspace.no_contexts')}
          </p>
        ) : (
          <div className="max-h-[45vh] overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)]">
            {filteredContexts.map((context) => (
              <div key={context.id} className="border-b border-[var(--border-subtle)] px-3 py-2 last:border-b-0">
                <div className="flex items-center gap-2">
                  <FolderOpen size={13} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-[length:var(--text-13)] text-[var(--text-primary)]">{context.title}</span>
                  <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{context.messages.length}</span>
                  <IconButton label={t('tools.prompt_optimizer.workspace.context_preview')} size="xs" onClick={() => setExpandedId(expandedId === context.id ? null : context.id)}>
                    <Eye size={12} />
                  </IconButton>
                  <Button variant="ghost" size="sm" onClick={() => void use(context)}>
                    {t('tools.prompt_optimizer.workspace.load_context')}
                  </Button>
                  <IconButton label={t('tools.prompt_optimizer.workspace.context_edit')} size="xs" onClick={() => startEdit(context)}>
                    <Pencil size={12} />
                  </IconButton>
                  <IconButton label={t('tools.prompt_optimizer.workspace.context_duplicate')} size="xs" onClick={() => void duplicate(context)}>
                    <Copy size={12} />
                  </IconButton>
                  <IconButton label={t('tools.prompt_optimizer.common.delete')} size="xs" onClick={() => void remove(context)}>
                    <Trash2 size={12} />
                  </IconButton>
                </div>
                {context.description && <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{context.description}</p>}
                {expandedId === context.id && (
                  <div className="mt-2 flex flex-col gap-1.5 rounded-[var(--r-sm)] bg-[var(--bg-raised)] p-2 text-[length:var(--text-11)]">
                    {context.messages.map((message) => (
                      <div key={message.id}>
                        <span className="font-semibold uppercase text-[var(--text-tertiary)]">{message.role}</span>
                        <pre className="whitespace-pre-wrap font-mono text-[var(--text-secondary)]">{message.content}</pre>
                      </div>
                    ))}
                    {Object.keys(context.variables).length > 0 && (
                      <pre className="whitespace-pre-wrap font-mono text-[var(--text-tertiary)]">{JSON.stringify(context.variables, null, 2)}</pre>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}