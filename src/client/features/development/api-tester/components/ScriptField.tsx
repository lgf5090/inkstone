import { useEffect, useRef, useState } from 'react'
import { Button } from '../../../../components/primitives'
import { Textarea } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { highlightWithPrism } from '../../../../lib/markdown/prism'

const SNIPPETS: Record<'pre' | 'tests', Array<{ label: string; code: string }>> = {
  pre: [
    { label: 'pm.environment.set', code: "pm.environment.set('key', 'value');" },
    { label: 'pm.globals.set', code: "pm.globals.set('key', 'value');" },
    { label: 'pm.variables.set', code: "pm.variables.set('key', 'value');" },
    { label: 'pm.request.headers.upsert', code: "pm.request.headers.upsert({ key: 'X-Header', value: 'value' });" },
    { label: 'pm.request.params.add', code: "pm.request.params.add({ key: 'param', value: 'value' });" },
    { label: 'pm.request.body.update', code: "pm.request.body.update('{\"key\":\"value\"}');" },
  ],
  tests: [
    { label: 'pm.test', code: "pm.test('status is 200', () => {\n  pm.response.to.have.status(200);\n});" },
    { label: 'pm.expect(...).to.equal', code: "pm.test('field matches', () => {\n  pm.expect(pm.response.json().id).to.equal(1);\n});" },
    { label: 'pm.response.to.be.ok', code: "pm.test('ok', () => {\n  pm.response.to.be.ok();\n});" },
    { label: 'pm.expect(...).to.include', code: "pm.test('list contains item', () => {\n  pm.expect(pm.response.json().items).to.include('value');\n});" },
    { label: 'pm.environment.set', code: "pm.environment.set('token', pm.response.json().token);" },
    { label: 'pm.test.skip', code: "pm.test.skip('pending case');" },
  ],
}

function escapeHtml(source: string): string {
  return source
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * The script editor field behind the pre-request, tests and description tabs.
 *
 * Script tabs render a Prism-highlighted layer under a transparent textarea so the field stays a
 * real, keyboard- and screen-reader-native control while gaining syntax colour and `pm` snippets.
 */
export function ScriptField({
  value,
  onChange,
  hint,
  label,
  placeholder,
  kind = 'text',
}: {
  value: string
  onChange: (value: string) => void
  hint: string
  label: string
  placeholder?: string
  /** `pre` and `tests` enable JavaScript highlighting and their pm snippet bar. */
  kind?: 'text' | 'pre' | 'tests'
}) {
  const isScript = kind !== 'text'
  const [html, setHtml] = useState(() => escapeHtml(value))
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const highlightRef = useRef<HTMLPreElement | null>(null)

  useEffect(() => {
    let cancelled = false
    setHtml(escapeHtml(value))
    if (!isScript) return () => {
      cancelled = true
    }
    void highlightWithPrism(value, 'javascript')
      .then((highlighted) => {
        if (!cancelled && highlighted) setHtml(highlighted.html)
      })
      .catch((error) => {
        console.warn('[inkstone] API Tester script highlight failed', error)
      })
    return () => {
      cancelled = true
    }
  }, [value, isScript])

  const insertSnippet = (snippet: string) => {
    const element = textareaRef.current
    const start = element?.selectionStart ?? value.length
    const end = element?.selectionEnd ?? value.length
    onChange(`${value.slice(0, start)}${snippet}${value.slice(end)}`)
    requestAnimationFrame(() => {
      const next = textareaRef.current
      if (!next) return
      const position = start + snippet.length
      next.focus()
      next.setSelectionRange(position, position)
    })
  }

  return (
    <div className="space-y-2">
      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{hint}</p>
      {isScript && (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('development.apitester.script_snippets')}>
          {SNIPPETS[kind].map((snippet) => (
            <Button
              key={snippet.label}
              type="button"
              size="xs"
              variant="secondary"
              className="font-mono text-[length:var(--text-10-5)]"
              onClick={() => insertSnippet(snippet.code)}
            >
              {snippet.label}
            </Button>
          ))}
        </div>
      )}
      <div className="relative">
        {isScript && (
          <pre
            ref={highlightRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre-wrap break-words rounded-[var(--r-md)] border border-transparent px-2.5 py-2 font-mono text-[length:var(--text-12)] leading-relaxed"
          >
            <code className="hljs language-javascript" dangerouslySetInnerHTML={{ __html: html }} />
          </pre>
        )}
        <Textarea
          ref={textareaRef}
          value={value}
          placeholder={placeholder}
          aria-label={label}
          spellCheck={false}
          onScroll={(event) => {
            if (highlightRef.current) highlightRef.current.scrollTop = event.currentTarget.scrollTop
          }}
          className={cn(
            'min-h-[220px] resize-y font-mono text-[length:var(--text-12)]',
            isScript && 'relative bg-transparent text-transparent caret-[var(--text-primary)] selection:bg-[var(--accent-soft)]',
          )}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </div>
  )
}