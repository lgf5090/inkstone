import { useEffect, useRef, useState } from 'react'
import { Copy, Eraser, History, Play, Settings, Sparkles, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../../../components/primitives'
import { Segmented, Switch } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Drawer, Modal, Tooltip, confirm } from '../../../../components/overlay'
import { useLocale } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { calcT } from '../lib/calc-i18n'
import { copyToClipboard } from '../lib/clipboard'
import type { TextCalcLineResult } from './engine'
import { TextCalcEditor } from './TextCalcEditor'
import { TextCalcMobileResults, TextCalcResults } from './TextCalcResults'
import { TextCalcTemplateMenu } from './TextCalcTemplateMenu'
import { lineText, resultsText } from './format'
import { removeLegacyTextCalcKeys } from './storage'
import { useTextCalcDocument } from './use-textcalc-document'

const PRECISION_OPTIONS = [6, 8, 10, 12, 14] as const

function timestamp(value: number, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value)
}

export function TextCalcView() {
  const locale = useLocale()
  const {
    text,
    setText,
    settings,
    updateSettings,
    history,
    clearHistory: clearStoredHistory,
    removeHistory,
    evaluation,
    pending,
    runError,
    commitEvaluation,
    applyDocument,
  } = useTextCalcDocument()
  const [cursorLine, setCursorLine] = useState(1)
  const [examplesOpen, setExamplesOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const examplesAnchor = useRef<HTMLDivElement>(null)

  useEffect(() => {
    removeLegacyTextCalcKeys()
  }, [])

  const syncCursor = () => {
    const editor = editorRef.current
    if (!editor) return
    const before = editor.value.slice(0, editor.selectionStart ?? 0)
    setCursorLine(before.split('\n').length)
  }

  const copyResults = () => {
    const payload = resultsText(evaluation)
    if (!payload) return
    void copyToClipboard(payload).then((ok) => {
      useUi.getState().toast({
        title: calcT(ok ? 'tools.calculator.textcalc.copy_done' : 'tools.calculator.textcalc.copy_failed'),
        tone: ok ? 'success' : 'danger',
      })
    })
  }

  const clearDocument = async () => {
    if (!text.trim()) return
    const accepted = await confirm({
      title: calcT('tools.calculator.textcalc.clear_confirm'),
      confirmLabel: calcT('tools.calculator.common.clear'),
      cancelLabel: calcT('tools.calculator.common.cancel'),
      tone: 'danger',
    })
    if (accepted) applyDocument('')
  }

  const loadTemplate = async (body: string) => {
    if (text.trim() && text !== body) {
      const accepted = await confirm({
        title: calcT('tools.calculator.textcalc.example.confirm'),
        confirmLabel: calcT('tools.calculator.common.ok'),
        cancelLabel: calcT('tools.calculator.common.cancel'),
      })
      if (!accepted) return
    }
    applyDocument(body)
    setCursorLine(1)
    useUi.getState().toast({ title: calcT('tools.calculator.textcalc.example.loaded'), tone: 'success' })
  }

  const clearHistory = async () => {
    if (!history.length) return
    const accepted = await confirm({
      title: calcT('tools.calculator.textcalc.history.clear_confirm'),
      confirmLabel: calcT('tools.calculator.common.clear'),
      cancelLabel: calcT('tools.calculator.common.cancel'),
      tone: 'danger',
    })
    if (!accepted) return
    clearStoredHistory()
  }

  const sourceLines = text.split(/\r?\n/)
  const lineCount = Math.max(1, sourceLines.length)
  const selected: TextCalcLineResult | undefined = evaluation.lines[cursorLine - 1]
  const selectedText = selected && selected.kind !== 'empty'
    ? lineText(selected)
    : calcT('tools.calculator.textcalc.none')
  const lastText = evaluation.lastValue?.text ?? calcT('tools.calculator.textcalc.none')
  const lastDetail = evaluation.lastValue ? evaluation.lines[evaluation.lastValue.line]?.detail : undefined
  const canCopy = Boolean(evaluation.lastValue)

  return (
    <div data-testid="textcalc-root" aria-busy={pending} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--bg-base)]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="min-w-0">
          <h1 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
            {calcT('tools.calculator.textcalc.title')}
          </h1>
          <p className="mt-0.5 hidden text-[length:var(--text-11)] text-[var(--text-tertiary)] sm:block">
            {calcT('tools.calculator.textcalc.note')} · {calcT('tools.calculator.textcalc.local_only')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="secondary" icon={<Play size={13} />} onClick={commitEvaluation}>
            {calcT('tools.calculator.textcalc.evaluate')}
          </Button>
          <div ref={examplesAnchor} className="inline-flex">
            <Tooltip label={calcT('tools.calculator.textcalc.examples')}>
              <IconButton
                label={calcT('tools.calculator.textcalc.examples')}
                size="sm"
                onClick={() => setExamplesOpen(true)}
              >
                <Sparkles size={14} />
              </IconButton>
            </Tooltip>
          </div>
          <Tooltip label={calcT('tools.calculator.textcalc.copy')}>
            <IconButton
              label={calcT('tools.calculator.textcalc.copy')}
              size="sm"
              disabled={!canCopy}
              onClick={copyResults}
            >
              <Copy size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip label={calcT('tools.calculator.textcalc.history.title')}>
            <IconButton
              label={calcT('tools.calculator.textcalc.history.title')}
              size="sm"
              onClick={() => setHistoryOpen(true)}
            >
              <History size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip label={calcT('tools.calculator.textcalc.settings.title')}>
            <IconButton
              label={calcT('tools.calculator.textcalc.settings.title')}
              size="sm"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip label={calcT('tools.calculator.textcalc.clear')}>
            <IconButton
              label={calcT('tools.calculator.textcalc.clear')}
              size="sm"
              disabled={!text}
              onClick={() => void clearDocument()}
            >
              <Eraser size={14} />
            </IconButton>
          </Tooltip>
        </div>
      </header>

      {evaluation.limit && (
        <div role="alert" data-testid="textcalc-limit" className="shrink-0 border-b border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
          <p className="font-medium">{calcT('tools.calculator.textcalc.limit.title')}</p>
          <p className="mt-0.5">
            {calcT(
              evaluation.limit.kind === 'lines'
                ? 'tools.calculator.textcalc.limit.lines'
                : 'tools.calculator.textcalc.limit.chars',
              { actual: evaluation.limit.actual, max: evaluation.limit.max },
            )}
          </p>
        </div>
      )}

      {runError && (
        <div role="alert" className="shrink-0 border-b border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
          {calcT(runError === 'timeout' ? 'tools.calculator.textcalc.evaluation_timeout' : 'tools.calculator.textcalc.evaluation_failed')}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <TextCalcEditor
            editorRef={editorRef}
            gutterRef={gutterRef}
            text={text}
            lineCount={lineCount}
            onChange={setText}
            onCursorChange={syncCursor}
            onScrollTop={(top) => {
              if (railRef.current) railRef.current.scrollTop = top
            }}
          />
          <TextCalcResults evaluation={evaluation} railRef={railRef} />
        </div>
        <TextCalcMobileResults evaluation={evaluation} />
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
        <span className="inline-flex min-w-0 items-center gap-1">
          <span>{calcT('tools.calculator.textcalc.last')}</span>
          <span role="status" aria-live="polite" data-testid="textcalc-last-result" className="max-w-[220px] truncate font-mono font-medium text-[var(--text-primary)]">
            {lastText}
          </span>
          {lastDetail && (
            <span className="hidden max-w-[300px] truncate font-mono text-[var(--text-quaternary)] md:inline">
              {lastDetail}
            </span>
          )}
        </span>
        <span className="inline-flex min-w-0 items-center gap-1">
          <span>{calcT('tools.calculator.textcalc.cursor', { line: cursorLine })}</span>
          <span className="max-w-[220px] truncate font-mono font-medium text-[var(--text-primary)]">{selectedText}</span>
        </span>
        <span className="hidden md:ml-auto md:inline">{calcT('tools.calculator.textcalc.hint')}</span>
      </footer>

      <TextCalcTemplateMenu
        anchor={examplesAnchor}
        open={examplesOpen}
        onClose={() => setExamplesOpen(false)}
        onSelect={(body) => { void loadTemplate(body) }}
      />

      <Modal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title={calcT('tools.calculator.textcalc.settings.title')}
        width={430}
      >
        <div className="space-y-4 py-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {calcT('tools.calculator.textcalc.settings.angle')}
            </span>
            <Segmented
              value={settings.angleMode}
              onChange={(value) => updateSettings({ angleMode: value })}
              size="sm"
              label={calcT('tools.calculator.textcalc.settings.angle')}
              options={[
                { value: 'deg', label: calcT('tools.calculator.textcalc.settings.deg') },
                { value: 'rad', label: calcT('tools.calculator.textcalc.settings.rad') },
              ]}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {calcT('tools.calculator.textcalc.settings.precision')}
            </span>
            <SelectMenu
              label={calcT('tools.calculator.textcalc.settings.precision')}
              value={String(settings.precision)}
              onChange={(value) => updateSettings({ precision: Number(value) })}
              width={180}
              options={PRECISION_OPTIONS.map((value) => ({
                value: String(value),
                label: calcT('tools.calculator.textcalc.settings.precision_value', { value }),
              }))}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {calcT('tools.calculator.textcalc.settings.thousands')}
            </span>
            <Switch
              checked={settings.thousands}
              onChange={(next) => updateSettings({ thousands: next })}
              label={calcT('tools.calculator.textcalc.settings.thousands')}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {calcT('tools.calculator.textcalc.settings.bases')}
            </span>
            <Switch
              checked={settings.bases}
              onChange={(next) => updateSettings({ bases: next })}
              label={calcT('tools.calculator.textcalc.settings.bases')}
            />
          </div>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{calcT('tools.calculator.textcalc.local_only')}</p>
        </div>
      </Modal>

      <Drawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        side="right"
        width="min(340px, calc(100vw - 24px))"
        title={calcT('tools.calculator.textcalc.history.title')}
      >
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {calcT('tools.calculator.textcalc.history.count', { count: history.length })}
            </span>
            {history.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => void clearHistory()}>
                {calcT('tools.calculator.textcalc.history.clear')}
              </Button>
            )}
          </div>
          {history.length === 0 ? (
            <p className="px-3 py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {calcT('tools.calculator.textcalc.history.empty')}
            </p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto p-2">
              {history.map((entry) => (
                <li key={entry.id} className="group flex items-start gap-1 rounded-[var(--r-sm)] hover:bg-[var(--bg-hover)]">
                  <button
                    type="button"
                    className="min-h-11 min-w-0 flex-1 px-2 py-1.5 text-left"
                    onClick={() => {
                      applyDocument(entry.text)
                      setCursorLine(1)
                      setHistoryOpen(false)
                    }}
                  >
                    <span className="block truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {timestamp(entry.at, locale)} · {calcT('tools.calculator.textcalc.history.lines', { count: entry.lines })}
                    </span>
                    <span className="block truncate font-mono text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                      {entry.summary}
                    </span>
                  </button>
                  <IconButton
                    label={calcT('tools.calculator.textcalc.history.delete')}
                    size="sm"
                    className="mt-1 min-h-11 min-w-11"
                    onClick={() => removeHistory(entry.id)}
                  >
                    <Trash2 size={13} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Drawer>
    </div>
  )
}