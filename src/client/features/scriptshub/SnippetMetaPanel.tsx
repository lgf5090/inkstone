import { useState, type DragEvent, type RefObject } from 'react'
import { Copy, Image as ImageIcon, Paperclip, Plus, Trash2, Wand2 } from 'lucide-react'
import type { ScriptAsset, ScriptSnippetDetail, ScriptSnippetPatch } from '@shared/scriptshub/types'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { copyText } from '../../lib/clipboard'
import { Badge, Button, IconButton, Spinner } from '../../components/primitives'
import { Input, Switch, Textarea } from '../../components/form'
import { useUi } from '../../store/ui'
import { assetUrl } from './api'
import { PublishPanel } from './publish-panel'
import type { Draft } from './snippet-editor-draft'

export function SnippetMetaPanel({ detail, draft, saving, trashed, activeFileId, modify, patchSafely, publishRef, assets, assetsLoading, assetsError, assetBusy, uploadRef, onUpload, onRemoveAsset, onReloadAssets, onOpenHistory }: {
  detail: ScriptSnippetDetail
  draft: Draft
  saving: boolean
  trashed: boolean
  activeFileId: string | null
  modify: (change: (current: Draft) => Draft) => void
  patchSafely: (input: ScriptSnippetPatch) => void
  publishRef: RefObject<HTMLDivElement | null>
  assets: ScriptAsset[]
  assetsLoading: boolean
  assetsError: string | null
  assetBusy: boolean
  uploadRef: RefObject<HTMLInputElement | null>
  onUpload: (file: File | undefined) => Promise<void>
  onRemoveAsset: (asset: ScriptAsset) => Promise<void>
  onReloadAssets: () => void
  onOpenHistory: () => void
}) {
  const toast = useUi((state) => state.toast)
  const [dragOver, setDragOver] = useState(false)
  const copyReference = async (asset: ScriptAsset) => {
    const url = `${window.location.origin}${assetUrl(asset.id)}`
    const markdown = asset.contentType.startsWith('image/') ? `![${asset.fileName}](${url})` : `[${asset.fileName}](${url})`
    const ok = await copyText(markdown)
    toast({ title: ok ? t('scriptshub.assets.ref_copied') : t('scriptshub.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }
  const dragHasFiles = (event: DragEvent<HTMLElement>) => Array.from(event.dataTransfer.types).includes('Files')
  return (
    <aside className="w-full space-y-3 border-t border-[var(--border-subtle)] p-3 md:p-4 xl:w-[310px] xl:shrink-0 xl:overflow-y-auto xl:border-t-0 xl:border-l">
      <section className="space-y-2.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
        <label className="block space-y-1.5">
          <span className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{t('scriptshub.editor.description')}</span>
          <Textarea
            rows={2}
            disabled={saving || trashed}
            value={draft.description}
            placeholder={t('scriptshub.editor.description_placeholder')}
            onChange={(event) => modify((current) => ({ ...current, description: event.target.value }))}
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{t('scriptshub.editor.source_url')}</span>
          <Input
            type="url"
            disabled={saving || trashed}
            value={draft.sourceUrl}
            placeholder="https://"
            onChange={(event) => modify((current) => ({ ...current, sourceUrl: event.target.value }))}
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{t('scriptshub.editor.notes')}</span>
          <Textarea
            rows={4}
            disabled={saving || trashed}
            value={draft.notes}
            placeholder={t('scriptshub.editor.notes_placeholder')}
            onChange={(event) => modify((current) => ({ ...current, notes: event.target.value }))}
          />
        </label>
        <label className="flex items-center gap-2.5">
          <Switch
            checked={detail.isDeprecated}
            disabled={saving || trashed}
            label={t('scriptshub.editor.deprecated')}
            onChange={(next) => patchSafely({ isDeprecated: next })}
          />
          <span className="min-w-0 flex-1">
            <span className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{t('scriptshub.editor.deprecated')}</span>
            <span className="block text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('scriptshub.editor.deprecated_hint')}</span>
          </span>
          {detail.isDeprecated && <Badge tone="warning">{t('scriptshub.list.deprecated')}</Badge>}
        </label>
      </section>

      <div ref={publishRef}>
        <PublishPanel detail={detail} activeFileId={activeFileId} />
      </div>

      <section
        aria-labelledby="scriptshub-assets-heading"
        className={cn(
          'rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3 transition-colors',
          dragOver && 'border-[var(--accent)] bg-[var(--bg-hover)]',
        )}
        onDragOver={(event) => {
          if (trashed || !dragHasFiles(event)) return
          event.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false)
        }}
        onDrop={(event) => {
          if (trashed || !dragHasFiles(event)) return
          event.preventDefault()
          setDragOver(false)
          void onUpload(event.dataTransfer.files?.[0])
        }}
      >
        <div className="flex items-center gap-1.5">
          <Paperclip size={12} aria-hidden="true" className="text-[var(--text-quaternary)]" />
          <h2 id="scriptshub-assets-heading" className="min-w-0 flex-1 text-[length:var(--text-11-5)] font-semibold text-[var(--text-secondary)]">
            {t('scriptshub.assets.title')}
          </h2>
          <input
            ref={uploadRef}
            type="file"
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
            disabled={trashed}
            accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,application/zip,text/plain,application/json"
            onChange={(event) => void onUpload(event.target.files?.[0])}
          />
          <IconButton label={t('scriptshub.assets.upload')} size="xs" disabled={trashed} onClick={() => uploadRef.current?.click()}>
            {assetBusy ? <Spinner size={11} /> : <Plus size={12} aria-hidden="true" />}
          </IconButton>
        </div>
        {dragOver && (
          <p role="status" className="mt-2 rounded-[var(--r-sm)] border border-dashed border-[var(--accent)] px-2 py-1.5 text-center text-[length:var(--text-10-5)] text-[var(--accent)]">
            {t('scriptshub.assets.drop_hint')}
          </p>
        )}
        {assetsLoading ? (
          <div className="mt-2 flex justify-center py-2"><Spinner size={13} /></div>
        ) : assetsError ? (
          <div role="alert" className="mt-2 space-y-1 text-[length:var(--text-10-5)] text-[var(--danger)]">
            <p>{t('scriptshub.assets.load_failed')}</p>
            <Button size="sm" variant="ghost" onClick={() => onReloadAssets()}>{t('scriptshub.common.retry')}</Button>
          </div>
        ) : assets.length === 0 ? (
          <p className="mt-2 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('scriptshub.assets.empty')}</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {assets.map((asset) => (
              <li key={asset.id} className="flex items-center gap-1.5 rounded-[var(--r-sm)] px-1 py-0.5 hover:bg-[var(--bg-hover)]">
                {asset.contentType.startsWith('image/') ? (
                  <img src={assetUrl(asset.id)} alt={asset.fileName} className="size-6 shrink-0 rounded-[var(--r-xs)] object-cover" />
                ) : (
                  <ImageIcon size={12} aria-hidden="true" className="shrink-0 text-[var(--text-quaternary)]" />
                )}
                <a href={assetUrl(asset.id)} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-[length:var(--text-10-5)] text-[var(--text-secondary)] hover:text-[var(--accent)]">
                  {asset.fileName}
                </a>
                <IconButton label={t('scriptshub.assets.copy_ref')} size="xs" onClick={() => void copyReference(asset)}>
                  <Copy size={10} aria-hidden="true" />
                </IconButton>
                <IconButton label={t('scriptshub.assets.delete')} size="xs" onClick={() => void onRemoveAsset(asset)}>
                  <Trash2 size={10} aria-hidden="true" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        {!trashed && !assetsLoading && !assetsError && (
          <p className="mt-2 text-[length:var(--text-10)] text-[var(--text-quaternary)]">{t('scriptshub.assets.paste_hint')}</p>
        )}
      </section>

      <Button variant="secondary" block icon={<Wand2 size={13} aria-hidden="true" />} onClick={onOpenHistory}>
        {t('scriptshub.revisions.open', { count: detail.revisionCount })}
      </Button>
    </aside>
  )
}