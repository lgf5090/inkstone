import { useCallback, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react'
import type { NotePropertyKeyInfo } from '@shared/types'
import { notesApi } from '../../lib/api-notes'
import { t } from '../../lib/i18n'
import { Button, IconButton } from '../../components/primitives'
import { Checkbox, Input } from '../../components/form'
import { confirm, prompt } from '../../components/overlay'
import { useUi } from '../../store/ui'

function PropertyKeyRow({
  info, index, total, onMove, onChanged,
}: {
  info: NotePropertyKeyInfo
  index: number
  total: number
  onMove: (index: number, direction: -1 | 1) => void
  onChanged: () => void
}) {
  const toast = useUi((state) => state.toast)
  const [alias, setAlias] = useState(info.alias)
  const [saving, setSaving] = useState(false)

  useEffect(() => setAlias(info.alias), [info.alias])

  const update = async (patch: { hidden?: boolean; alias?: string }) => {
    setSaving(true)
    try {
      await notesApi.notes.propertyKeys.update({ key: info.keyKey, hidden: patch.hidden ?? info.hidden, alias: patch.alias ?? alias })
      onChanged()
    } catch (error) {
      toast({ title: t('notes.property_pref_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  const rename = async () => {
    const next = await prompt({ title: t('notes.property_rename_title'), description: info.key, placeholder: t('notes.property_rename_placeholder') })
    if (!next?.trim() || next.trim().toLowerCase() === info.keyKey) return
    try {
      await notesApi.notes.propertyKeys.rename(info.key, next.trim())
      toast({ title: t('notes.property_rewrite_queued'), tone: 'success' })
      onChanged()
    } catch (error) {
      toast({ title: t('notes.property_rename_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    }
  }

  const remove = async () => {
    const accepted = await confirm({
      title: t('notes.property_delete_confirm', { value0: info.key }),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    })
    if (!accepted) return
    try {
      await notesApi.notes.propertyKeys.remove(info.key)
      toast({ title: t('notes.property_rewrite_queued'), tone: 'success' })
      onChanged()
    } catch (error) {
      toast({ title: t('notes.property_delete_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    }
  }

  return (
    <li data-property-key={info.keyKey} className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{info.key}</p>
        <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('notes.property_usage', { value0: info.count })}</p>
      </div>
      <Input
        aria-label={t('notes.property_alias_label', { value0: info.key })}
        value={alias}
        placeholder={t('notes.property_alias_placeholder')}
        onChange={(event) => setAlias(event.target.value)}
        onBlur={() => { if (alias !== info.alias) void update({ alias: alias.trim() }) }}
        className="h-8 w-36"
      />
      <label className="inline-flex items-center gap-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
        <Checkbox
          checked={info.hidden}
          disabled={saving}
          ariaLabel={t('notes.property_hide_label', { value0: info.key })}
          onChange={(checked) => void update({ hidden: checked })}
        />
        {t('notes.property_hidden')}
      </label>
      <div className="flex items-center gap-0.5">
        <IconButton label={t('common.move_up')} size="sm" disabled={index === 0} onClick={() => onMove(index, -1)}><ArrowUp size={13}/></IconButton>
        <IconButton label={t('common.move_down')} size="sm" disabled={index === total - 1} onClick={() => onMove(index, 1)}><ArrowDown size={13}/></IconButton>
        <IconButton label={t('notes.property_rename')} size="sm" onClick={() => void rename()}><Pencil size={13}/></IconButton>
        <IconButton label={t('notes.property_delete')} size="sm" onClick={() => void remove()}><Trash2 size={13}/></IconButton>
      </div>
    </li>
  )
}

export function PropertyKeysPanel({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const toast = useUi((state) => state.toast)
  const [keys, setKeys] = useState<NotePropertyKeyInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const result = await notesApi.notes.propertyKeys.list()
      setKeys(result.keys)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const refresh = useCallback(() => {
    void load()
    onChanged()
  }, [load, onChanged])

  const move = async (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= keys.length) return
    const next = [...keys]
    ;[next[index], next[target]] = [next[target]!, next[index]!]
    setKeys(next)
    try {
      for (let i = 0; i < next.length; i++) {
        const orderKey = String((i + 1) * 1000).padStart(12, '0')
        if (next[i]!.orderKey !== orderKey) {
          await notesApi.notes.propertyKeys.update({ key: next[i]!.keyKey, hidden: next[i]!.hidden, alias: next[i]!.alias, orderKey })
        }
      }
      onChanged()
    } catch (cause) {
      toast({ title: t('notes.property_pref_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
      void load()
    }
  }

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col p-4">
      <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
        <div>
          <h3 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">{t('notes.property_keys_title')}</h3>
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('notes.property_keys_desc')}</p>
        </div>
        <Button size="sm" variant="secondary" onClick={onBack}>{t('common.back')}</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? (
          <div role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)] p-3 text-[length:var(--text-13)] text-[var(--text-secondary)]">
            <p>{error}</p>
            <Button size="sm" variant="ghost" className="mt-2" onClick={refresh}>{t('common.retry')}</Button>
          </div>
        ) : loading ? (
          <p className="py-6 text-center text-[length:var(--text-13)] text-[var(--text-quaternary)]">{t('common.loading')}</p>
        ) : keys.length === 0 ? (
          <p className="py-6 text-center text-[length:var(--text-13)] text-[var(--text-quaternary)]">{t('notes.property_keys_empty')}</p>
        ) : (
          <ul className="space-y-1.5">
            {keys.map((info, index) => (
              <PropertyKeyRow
                key={info.keyKey}
                info={info}
                index={index}
                total={keys.length}
                onMove={(from, direction) => { void move(from, direction) }}
                onChanged={refresh}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}