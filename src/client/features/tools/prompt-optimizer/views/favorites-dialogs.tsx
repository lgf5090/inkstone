/**
 * Favorites editor and category management dialogs, split out of the shelf view.
 */

import { useEffect, useRef, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Swatch } from '../../../../components/color-swatch'
import { Modal, confirm } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import type { FavoritePrompt, Workspace } from '@shared/tools/prompt-optimizer/types'
import type { FavoriteInput } from '@shared/tools/prompt-optimizer/schemas'
import { usePromptOptimizerStore } from '../store'

export function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

function defaultsForWorkspace(workspace: Workspace): { functionMode: FavoriteInput['functionMode']; optimizationMode: 'system' | 'user'; imageSubMode: NonNullable<FavoriteInput['imageSubMode']> } {
  if (workspace === 'image_image2image') return { functionMode: 'image', optimizationMode: 'system', imageSubMode: 'image2image' }
  if (workspace === 'image_multiimage') return { functionMode: 'image', optimizationMode: 'system', imageSubMode: 'multiimage' }
  if (workspace === 'image_text2image') return { functionMode: 'image', optimizationMode: 'system', imageSubMode: 'text2image' }
  if (workspace === 'pro_variable') return { functionMode: 'context', optimizationMode: 'user', imageSubMode: 'text2image' }
  if (workspace === 'pro_multi') return { functionMode: 'context', optimizationMode: 'system', imageSubMode: 'text2image' }
  return { functionMode: 'basic', optimizationMode: workspace === 'basic_system' ? 'system' : 'user', imageSubMode: 'text2image' }
}

export function FavoriteEditorModal({ open, editing, onClose }: { open: boolean; editing: FavoritePrompt | null; onClose: () => void }) {
  const categories = usePromptOptimizerStore((s) => s.categories)
  const images = usePromptOptimizerStore((s) => s.images)
  const workspace = usePromptOptimizerStore((s) => s.workspace)
  const saveFavorite = usePromptOptimizerStore((s) => s.saveFavorite)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [functionMode, setFunctionMode] = useState<FavoriteInput['functionMode']>('basic')
  const [optimizationMode, setOptimizationMode] = useState<'system' | 'user'>('system')
  const [imageSubMode, setImageSubMode] = useState<NonNullable<FavoriteInput['imageSubMode']>>('text2image')
  const [saving, setSaving] = useState(false)
  const [coverId, setCoverId] = useState('')
  const editingRef = useRef(editing)
  editingRef.current = editing
  const editingId = editing?.id ?? ''

  useEffect(() => {
    if (!open) return
    const source = editingRef.current
    const defaults = defaultsForWorkspace(workspace)
    setCoverId(String(source?.metadata.coverAssetId ?? ''))
    setTitle(source?.title ?? '')
    setContent(source?.content ?? '')
    setDescription(source?.description ?? '')
    setTags(source?.tags.join(', ') ?? '')
    setCategoryId(source?.categoryId ?? '')
    setFunctionMode(source?.functionMode === 'image' || source?.functionMode === 'video' || source?.functionMode === 'context' || source?.functionMode === 'basic' ? source.functionMode : defaults.functionMode)
    setOptimizationMode(source?.optimizationMode === 'user' || source?.optimizationMode === 'system'
      ? source.optimizationMode
      : defaults.optimizationMode)
    setImageSubMode(source?.imageSubMode === 'image2image' || source?.imageSubMode === 'multiimage' || source?.imageSubMode === 'text2image'
      ? source.imageSubMode
      : defaults.imageSubMode)
  }, [open, editingId, workspace])

  const submit = async () => {
    if (!title.trim() || !content.trim()) return
    setSaving(true)
    const metadata = { ...(editing?.metadata ?? { origin: 'manual' }) }
    if (coverId) metadata.coverAssetId = coverId
    else delete metadata.coverAssetId
    const ok = await saveFavorite({
      title: title.trim(),
      content,
      description,
      functionMode,
      ...(functionMode === 'image' ? { imageSubMode } : { optimizationMode }),
      categoryId: categoryId || null,
      tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      metadata,
      examples: editing?.examples ?? [],
    }, editing?.id)
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? t('tools.prompt_optimizer.favorites.edit_title') : t('tools.prompt_optimizer.favorites.new')}
      width={680}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('tools.prompt_optimizer.common.cancel')}</Button>
          <Button variant="primary" loading={saving} disabled={!title.trim() || !content.trim() || saving} onClick={() => void submit()}>
            {t('tools.prompt_optimizer.common.save')}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('tools.prompt_optimizer.favorites.title_field')} required>
          <Input value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label={t('tools.prompt_optimizer.favorites.content_field')} required>
          <Textarea value={content} rows={9} onChange={(event) => setContent(event.target.value)} className="font-mono text-[length:var(--text-13)]" />
        </Field>
        <Field label={t('tools.prompt_optimizer.favorites.description_field')}>
          <Textarea value={description} rows={2} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('tools.prompt_optimizer.favorites.mode')}>
            <SelectMenu
              label={t('tools.prompt_optimizer.favorites.mode')}
              value={functionMode}
              options={[
                { value: 'basic', label: t('tools.prompt_optimizer.favorites.mode_basic') },
                { value: 'context', label: t('tools.prompt_optimizer.favorites.mode_context') },
                { value: 'image', label: t('tools.prompt_optimizer.favorites.mode_image') },
              ]}
              onChange={(value) => setFunctionMode(value === 'context' || value === 'image' ? value : 'basic')}
              width={220}
            />
          </Field>
          {functionMode === 'image' ? (
            <Field label={t('tools.prompt_optimizer.favorites.image_sub_mode')}>
              <SelectMenu
                label={t('tools.prompt_optimizer.favorites.image_sub_mode')}
                value={imageSubMode}
                options={[
                  { value: 'text2image', label: t('tools.prompt_optimizer.favorites.sub_text2image') },
                  { value: 'image2image', label: t('tools.prompt_optimizer.favorites.sub_image2image') },
                  { value: 'multiimage', label: t('tools.prompt_optimizer.favorites.sub_multiimage') },
                ]}
                onChange={(value) => setImageSubMode(value === 'image2image' || value === 'multiimage' ? value : 'text2image')}
                width={220}
              />
            </Field>
          ) : (
            <Field label={t('tools.prompt_optimizer.favorites.optimization_mode')}>
              <SelectMenu
                label={t('tools.prompt_optimizer.favorites.optimization_mode')}
                value={optimizationMode}
                options={[
                  { value: 'system', label: t('tools.prompt_optimizer.favorites.mode_system') },
                  { value: 'user', label: t('tools.prompt_optimizer.favorites.mode_user') },
                ]}
                onChange={(value) => setOptimizationMode(value === 'user' ? 'user' : 'system')}
                width={220}
              />
            </Field>
          )}
        </div>
        <div className="flex items-end gap-2">
          <Field label={t('tools.prompt_optimizer.favorites.cover')}>
            <SelectMenu
              label={t('tools.prompt_optimizer.favorites.cover')}
              value={coverId}
              options={[
                { value: '', label: t('tools.prompt_optimizer.common.none') },
                ...images.map((asset) => ({ value: asset.id, label: asset.prompt || asset.id })),
              ]}
              onChange={setCoverId}
              width={260}
            />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('tools.prompt_optimizer.favorites.category')}>
            <SelectMenu
              label={t('tools.prompt_optimizer.favorites.category')}
              value={categoryId}
              options={[{ value: '', label: t('tools.prompt_optimizer.favorites.all_categories') }, ...categories.map((category) => ({ value: category.id, label: category.name }))]}
              onChange={setCategoryId}
              width={220}
            />
          </Field>
          <Field label={t('tools.prompt_optimizer.favorites.tags')}>
            <Input value={tags} onChange={(event) => setTags(event.target.value)} placeholder={t('tools.prompt_optimizer.favorites.tags')} />
          </Field>
        </div>
      </div>
    </Modal>
  )
}

const CATEGORY_COLORS = [
  { token: 'var(--accent)', label: 'tools.prompt_optimizer.favorites.color_accent' },
  { token: 'var(--success)', label: 'tools.prompt_optimizer.favorites.color_success' },
  { token: 'var(--warning)', label: 'tools.prompt_optimizer.favorites.color_warning' },
  { token: 'var(--danger)', label: 'tools.prompt_optimizer.favorites.color_danger' },
  { token: 'var(--text-secondary)', label: 'tools.prompt_optimizer.favorites.color_neutral' },
  { token: 'var(--text-tertiary)', label: 'tools.prompt_optimizer.favorites.color_muted' },
] as const

const DEPTH_CLASSES = ['pl-2', 'pl-6', 'pl-10', 'pl-14', 'pl-18', 'pl-22']

function categoryDepth(category: { parentId: string | null }, categories: { id: string; parentId: string | null }[]): number {
  let depth = 0
  let parentId = category.parentId
  const seen = new Set<string>()
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    const parent = categories.find((item) => item.id === parentId)
    if (!parent) break
    depth += 1
    parentId = parent.parentId
  }
  return depth
}

function categoryDescendants(id: string, categories: { id: string; parentId: string | null }[]): Set<string> {
  const found = new Set<string>([id])
  let changed = true
  while (changed) {
    changed = false
    for (const category of categories) {
      if (category.parentId && found.has(category.parentId) && !found.has(category.id)) {
        found.add(category.id)
        changed = true
      }
    }
  }
  return found
}

export function CategoriesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const categories = usePromptOptimizerStore((s) => s.categories)
  const saveCategory = usePromptOptimizerStore((s) => s.saveCategory)
  const deleteCategory = usePromptOptimizerStore((s) => s.deleteCategory)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [color, setColor] = useState('var(--accent)')
  const [parentId, setParentId] = useState('')
  const [saving, setSaving] = useState(false)
  const reset = () => {
    setEditingId(null)
    setName('')
    setColor('var(--accent)')
    setParentId('')
  }
  const excluded = editingId ? categoryDescendants(editingId, categories) : new Set<string>()
  const parentOptions = [
    { value: '', label: t('tools.prompt_optimizer.common.none') },
    ...categories
      .filter((category) => !excluded.has(category.id))
      .map((category) => ({
        value: category.id,
        label: `${'— '.repeat(categoryDepth(category, categories))}${category.name}`,
      })),
  ]
  const submit = async () => {
    if (!name.trim() || saving) return
    setSaving(true)
    const ok = await saveCategory({
      name: name.trim(),
      description: '',
      color,
      sortOrder: categories.find((category) => category.id === editingId)?.sortOrder ?? categories.length,
      ...(parentId ? { parentId } : {}),
    }, editingId ?? undefined)
    setSaving(false)
    if (ok) reset()
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.prompt_optimizer.favorites.manage_categories')}
      width={620}
      footer={<Button variant="ghost" onClick={onClose}>{t('tools.prompt_optimizer.common.close')}</Button>}
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('tools.prompt_optimizer.favorites.category_name')}>
            <Input value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label={t('tools.prompt_optimizer.favorites.category_parent')}>
            <SelectMenu
              label={t('tools.prompt_optimizer.favorites.category_parent')}
              value={parentId}
              options={parentOptions}
              onChange={setParentId}
              width={260}
            />
          </Field>
        </div>
        <Field label={t('tools.prompt_optimizer.favorites.category_color')}>
          <div role="group" aria-label={t('tools.prompt_optimizer.favorites.category_color')} className="flex items-center gap-2">
            {CATEGORY_COLORS.map((entry) => (
              <Swatch
                key={entry.token}
                color={entry.token}
                label={t(entry.label)}
                active={color === entry.token}
                onPick={() => setColor(entry.token)}
                background={entry.token}
                variant="format"
              />
            ))}
          </div>
        </Field>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" loading={saving} disabled={!name.trim() || saving} onClick={() => void submit()}>
            <Plus size={13} />
            {t(editingId ? 'tools.prompt_optimizer.common.save' : 'tools.prompt_optimizer.common.add')}
          </Button>
          {editingId && (
            <Button variant="ghost" size="sm" onClick={reset}>{t('tools.prompt_optimizer.common.cancel')}</Button>
          )}
        </div>
        {categories.toSorted((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name))
          .map((category) => {
            const depth = Math.min(categoryDepth(category, categories), DEPTH_CLASSES.length - 1)
            return (
              <div key={category.id} className={`flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] py-1 pr-2 ${DEPTH_CLASSES[depth]}`}>
                <Swatch
                  color={category.color}
                  label={category.name}
                  active={false}
                  onPick={() => { setColor(category.color) }}
                  background={category.color}
                  variant="format"
                />
                <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{category.name}</span>
                <IconButton
                  label={t('tools.prompt_optimizer.favorites.category_edit')}
                  size="xs"
                  onClick={() => {
                    setEditingId(category.id)
                    setName(category.name)
                    setColor(category.color)
                    setParentId(category.parentId ?? '')
                  }}
                >
                  <Pencil size={12} />
                </IconButton>
                <IconButton
                  label={t('tools.prompt_optimizer.common.delete')}
                  size="xs"
                  onClick={() => void confirm({
                    title: t('tools.prompt_optimizer.favorites.category_delete_confirm').replace('{name}', category.name),
                    tone: 'danger',
                  }).then((ok) => { if (ok) void deleteCategory(category.id) })}
                >
                  <Trash2 size={12} />
                </IconButton>
              </div>
            )
          })}
      </div>
    </Modal>
  )
}

