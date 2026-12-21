
import { Check, Copy, Download, FileText, Link2Off, Loader2, NotebookPen, RefreshCw, Sparkles, Trash2, X } from 'lucide-react'
import type { AssistantArtifact } from '@shared/assistant'
import { t } from '../../lib/i18n'
import { downloadTextFile, safeFileName } from '../../lib/export-note'
import { Button, IconButton } from '../../components/primitives'
import { Input } from '../../components/form'
import { Menu, Modal, type MenuItem } from '../../components/overlay'
import { DeferredCodeEditor } from '../../editor/CodeEditor'
import type { EditorSelectionInfo } from '../../editor/CodeEditor'
import { ArtifactBody } from './ArtifactBody'
import { ArtifactHistory, HistoryButton } from './ArtifactHistory'
import { CanvasAiPreview } from './CanvasAiPreview'
import { CanvasSelectionBar } from './CanvasSelectionBar'
import { type CanvasWriteRequest } from './canvas-ai'
import { type EditorAiAction } from './editor-ai'
import { LoadFailure } from './assistant-settings-shared'
import { WriteDiffView } from './editor-ai-diff'
import { ModeTabs, modePanelId, modeTabId } from './canvas-panel-support'
import type { DraftMode } from './canvas-panel-support'
import type { SaveState, SyncState } from './canvas-panel-parts'

import type { Dispatch, SetStateAction, RefObject } from 'react'
import type { AssistantSkill } from '@shared/assistant-skills'
import type { EditorSettings } from '@shared/types-editor-settings'
import type { WriteDiff } from './editor-ai-diff'
export interface CanvasPanelViewProps {
  title: string;
  setTitle: Dispatch<SetStateAction<string>>;
  linkedNoteId: string | null;
  linkedTitle: string | null;
  syncState: SyncState;
  pull: () => Promise<void>;
  unlink: () => Promise<void>;
  artifact: AssistantArtifact;
  mode: DraftMode;
  setMode: Dispatch<SetStateAction<DraftMode>>;
  setSelection: Dispatch<SetStateAction<EditorSelectionInfo | null>>;
  quickRef: RefObject<HTMLButtonElement | null>;
  quickOpen: boolean;
  aiBusy: boolean;
  setQuickOpen: Dispatch<SetStateAction<boolean>>;
  skills: AssistantSkill[];
  loadSkills: (query?: string) => Promise<void>;
  setHistoryOpen: Dispatch<SetStateAction<boolean>>;
  saveState: SaveState;
  conflict: boolean;
  setRetryTick: Dispatch<SetStateAction<number>>;
  adoptNew: () => void;
  keepMine: () => void;
  saveAsNew: () => void;
  saveError: string | null;
  noteReadFailed: string | null;
  setReadAttempt: Dispatch<SetStateAction<number>>;
  aiError: string | null;
  stop: () => void;
  setAiError: Dispatch<SetStateAction<string | null>>;
  content: string;
  edited: RefObject<boolean>;
  setContent: Dispatch<SetStateAction<string>>;
  settings: EditorSettings;
  sources: { notes: () => { id: string; title: string; excerpt: string; }[]; tags: () => { name: string; count: number; }[]; };
  handlers: { uploadFile: (file: File) => Promise<{ url: string; filename: string; isImage: boolean; } | null>; };
  copied: boolean;
  copy: () => void;
  push: () => Promise<void>;
  saveAsNote: () => Promise<void>;
  removeDraft: () => void;
  selection: EditorSelectionInfo | null;
  historyOpen: boolean;
  aiResult: { request: CanvasWriteRequest; answer: string; messageId: string | null; label: string; } | null;
  onSelectionAction: (action: EditorAiAction) => void;
  quickItems: MenuItem[];
  setAiResult: Dispatch<SetStateAction<{ request: CanvasWriteRequest; answer: string; messageId: string | null; label: string; } | null>>;
  applyAiResult: (next: string, messageId: string | null) => Promise<void>;
  noteConflict: { note: string; draft: string; } | null;
  noteDiff: WriteDiff | null;
  setNoteConflict: Dispatch<SetStateAction<{ note: string; draft: string; } | null>>;
  overwriteLinkedNote: () => Promise<void>;
}

export function CanvasPanelView({
  title,
  setTitle,
  linkedNoteId,
  linkedTitle,
  syncState,
  pull,
  unlink,
  artifact,
  mode,
  setMode,
  setSelection,
  quickRef,
  quickOpen,
  aiBusy,
  setQuickOpen,
  skills,
  loadSkills,
  setHistoryOpen,
  saveState,
  conflict,
  setRetryTick,
  adoptNew,
  keepMine,
  saveAsNew,
  saveError,
  noteReadFailed,
  setReadAttempt,
  aiError,
  stop,
  setAiError,
  content,
  edited,
  setContent,
  settings,
  sources,
  handlers,
  copied,
  copy,
  push,
  saveAsNote,
  removeDraft,
  selection,
  historyOpen,
  aiResult,
  onSelectionAction,
  quickItems,
  setAiResult,
  applyAiResult,
  noteConflict,
  noteDiff,
  setNoteConflict,
  overwriteLinkedNote,
}: CanvasPanelViewProps) {
  return (<>
      <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--border-subtle)] px-2 py-2">
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t('assistant.canvas.title_placeholder')}
          aria-label={t('assistant.canvas.title_placeholder')}
          className="h-8 text-[length:var(--text-12-5)]"
        />
        {linkedNoteId && (
          <div className="flex flex-wrap items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <FileText size={11} className="shrink-0 text-[var(--text-quaternary)]" />
            <span className="min-w-0 truncate">
              {t('assistant.canvas.linked', { title: linkedTitle || t('common.untitled_note') })}
            </span>
            {syncState === 'syncing' && (
              <span className="shrink-0 text-[var(--text-quaternary)]">{t('assistant.canvas.syncing')}</span>
            )}
            {syncState === 'failed' && (
              <span className="shrink-0 text-[var(--warning)]">{t('assistant.canvas.sync_failed')}</span>
            )}
            <Button size="sm" variant="ghost" className="ml-auto shrink-0" icon={<RefreshCw size={11} />} onClick={() => void pull()}>
              {t('assistant.canvas.pull_note')}
            </Button>
            <IconButton label={t('assistant.canvas.unlink')} size="sm" onClick={() => void unlink()}>
              <Link2Off size={11} />
            </IconButton>
          </div>
        )}
        <div className="flex items-center gap-2">
          <ModeTabs
            artifactId={artifact.id}
            mode={mode}
            onSelect={(next) => {
              setMode(next)
              if (next !== 'write') setSelection(null)
            }}
          />
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <IconButton
              ref={quickRef}
              label={t('assistant.canvas.quick_actions')}
              size="sm"
              aria-haspopup="menu"
              aria-expanded={quickOpen}
              disabled={aiBusy}
              onClick={() => {
                setQuickOpen((open) => !open)
                if (!skills.length) void loadSkills()
              }}
            >
              <Sparkles size={13} />
            </IconButton>
            <HistoryButton onOpen={() => { setSelection(null); setHistoryOpen(true) }} />
            <span aria-live="polite" className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
              {saveState === 'saving'
                ? t('assistant.canvas.saving')
                : saveState === 'saved'
                  ? t('assistant.canvas.saved')
                  : saveState === 'error'
                    ? t('assistant.canvas.unsaved')
                    : null}
            </span>
            {saveState === 'error' && !conflict && (
              <button
                type="button"
                onClick={() => setRetryTick((tick) => tick + 1)}
                className="shrink-0 text-[length:var(--text-10-5)] font-medium text-[var(--accent-on-soft)] hover:underline"
              >
                {t('assistant.canvas.retry_save')}
              </button>
            )}
          </div>
        </div>
      </div>
      {linkedNoteId && syncState === 'diverged' && (
        <div role="status" className="shrink-0 border-b border-[var(--border-subtle)] bg-[color-mix(in_oklab,var(--warning)_12%,transparent)] px-2 py-1.5">
          <p className="text-[length:var(--text-11-5)] font-medium text-[var(--text-primary)]">{t('assistant.canvas.diverged')}</p>
          <p className="mt-0.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">{t('assistant.canvas.diverged_hint')}</p>
        </div>
      )}
      {conflict && (
        <div role="alert" className="shrink-0 border-b border-[var(--border-subtle)] bg-[color-mix(in_oklab,var(--warning)_12%,transparent)] px-2 py-1.5">
          <p className="text-[length:var(--text-11-5)] font-medium text-[var(--text-primary)]">{t('assistant.canvas.conflict_title')}</p>
          <p className="mt-0.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">{t('assistant.canvas.conflict_hint')}</p>
          <div className="mt-1 flex flex-wrap gap-1">
            <Button size="sm" variant="secondary" onClick={adoptNew}>{t('assistant.canvas.adopt')}</Button>
            <Button size="sm" variant="secondary" onClick={keepMine}>{t('assistant.canvas.overwrite')}</Button>
            <Button size="sm" variant="ghost" onClick={saveAsNew}>{t('assistant.canvas.save_as_new')}</Button>
          </div>
        </div>
      )}
      {saveState === 'error' && saveError && (
        <div role="alert" className="shrink-0 border-b border-[var(--border-subtle)] px-2 py-1.5">
          <p className="text-[length:var(--text-11)] text-[var(--danger)]">{t('assistant.canvas.save_failed')}</p>
          <p className="mt-0.5 break-words text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{saveError}</p>
        </div>
      )}
      {noteReadFailed && (
        <div className="shrink-0 px-2 py-2">
          <LoadFailure
            messageKey="assistant.canvas.note_read_failed"
            detail={noteReadFailed}
            onRetry={() => setReadAttempt((attempt) => attempt + 1)}
          />
        </div>
      )}
      {(aiBusy || aiError) && (
        <div
          role={aiError ? 'alert' : 'status'}
          className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-2 py-1.5"
        >
          {aiBusy ? (
            <>
              <Loader2 size={12} className="shrink-0 animate-spin text-[var(--text-quaternary)]" />
              <span className="min-w-0 flex-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('assistant.canvas.ai_busy')}</span>
              <button
                type="button"
                onClick={stop}
                className="shrink-0 text-[length:var(--text-11)] font-medium text-[var(--accent-on-soft)] hover:underline"
              >
                {t('assistant.canvas.ai_stop')}
              </button>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">{aiError}</span>
              <IconButton label={t('assistant.edit.dismiss')} size="sm" onClick={() => setAiError(null)}>
                <X size={12} />
              </IconButton>
            </>
          )}
        </div>
      )}
      <div
        role="tabpanel"
        id={modePanelId(artifact.id, mode)}
        aria-labelledby={modeTabId(artifact.id, mode)}
        className="min-h-0 flex-1 overflow-hidden"
      >
        {mode === 'write' ? (
          <DeferredCodeEditor
            visible
            value={content}
            onChange={(next) => {
              edited.current = true
              setContent(next)
            }}
            settings={settings}
            sources={sources}
            handlers={handlers}
            onSelectionChange={setSelection}
            placeholder={t('assistant.canvas.placeholder')}
            className="h-full"
          />
        ) : (
          <ArtifactBody content={content} title={title} />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1 border-t border-[var(--border-subtle)] px-2 py-1.5">
        <Button size="sm" variant="ghost" icon={copied ? <Check size={12} /> : <Copy size={12} />} onClick={copy}>
          {copied ? t('assistant.canvas.copied') : t('assistant.canvas.copy')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Download size={12} />}
          onClick={() => downloadTextFile(`${safeFileName(title) || 'artifact'}.md`, content, 'text/markdown;charset=utf-8')}
        >
          {t('assistant.canvas.download')}
        </Button>
        {linkedNoteId ? (
          <Button size="sm" variant="ghost" icon={<RefreshCw size={12} />} onClick={() => void push()}>
            {t('assistant.canvas.sync_note')}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" icon={<NotebookPen size={12} />} onClick={() => void saveAsNote()}>
            {t('assistant.canvas.save_note')}
          </Button>
        )}
        <IconButton label={t('assistant.canvas.remove')} size="sm" className="ml-auto" onClick={removeDraft}>
          <Trash2 size={13} />
        </IconButton>
      </div>
      {mode === 'write' && selection && !historyOpen && !aiResult && (
        <CanvasSelectionBar
          selection={selection}
          onAction={onSelectionAction}
          onDismiss={() => setSelection(null)}
        />
      )}
      <Menu
        anchor={quickRef}
        open={quickOpen}
        onClose={() => setQuickOpen(false)}
        items={quickItems}
        align="end"
        width={250}
        label={t('assistant.canvas.quick_actions')}
      />
      {aiResult && (
        <CanvasAiPreview
          request={aiResult.request}
          label={aiResult.label}
          answer={aiResult.answer}
          content={content}
          saving={saveState === 'saving'}
          onClose={() => setAiResult(null)}
          onApply={(next) => void applyAiResult(next, aiResult.messageId)}
        />
      )}
      <Modal
        open={noteConflict !== null && noteDiff !== null}
        onClose={() => setNoteConflict(null)}
        title={t('assistant.canvas.sync_conflict_title')}
        description={t('assistant.canvas.sync_conflict_hint')}
        width={620}
        footer={(
          <>
            <Button size="sm" variant="ghost" onClick={() => setNoteConflict(null)}>
              {t('assistant.canvas.sync_conflict_keep')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void overwriteLinkedNote()}>
              {t('assistant.canvas.sync_conflict_overwrite')}
            </Button>
          </>
        )}
      >
        {noteDiff && (
          <div className="space-y-2">
            <p className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-secondary)]">
              {t('assistant.canvas.sync_conflict_scope')}
            </p>
            {/* The note is the "before" side: the diff reads as what this draft would change in the
                notebook, which is the decision the buttons below make. */}
            <WriteDiffView diff={noteDiff} />
          </div>
        )}
      </Modal>
      {historyOpen && <ArtifactHistory artifact={artifact} onClose={() => setHistoryOpen(false)} />}
    </>);
}
