import { useMemo, useState } from 'react'
import { Select } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import type { HttpRequestConfig, RequestKind } from '@shared/development/api-tester/types'
import {
  CODEGEN_LANGUAGES,
  generateCode,
} from '../lib/codegen'
import { toCodegenRequest } from '../lib/codegen-request'
import { activeVariables } from '../lib/variables'
import { useApiTesterStore } from '../store'
import { CodeBlock } from './CodeBlock'

const LANG_GROUPS = (() => {
  const groups = new Map<string, typeof CODEGEN_LANGUAGES>()
  for (const language of CODEGEN_LANGUAGES) {
    const list = groups.get(language.category) ?? []
    list.push(language)
    groups.set(language.category, list)
  }
  return Array.from(groups.entries())
})()

export function CodegenPanel({
  request,
  kind,
}: {
  request: HttpRequestConfig | null
  kind: RequestKind
}) {
  const [langId, setLangId] = useState('curl')
  const selected = CODEGEN_LANGUAGES.find((language) => language.id === langId)
  const activeState = useApiTesterStore((s) => s.state)
  const variables = useMemo(() => activeVariables(activeState), [activeState])
  const oauthMissing = request?.auth.type === 'oauth2' && !request.auth.oauth2?.accessToken

  const code = useMemo(() => {
    if (!request) return ''
    try {
      return generateCode(langId, toCodegenRequest(request, kind, variables))
    } catch (error) {
      console.warn('[inkstone] API Tester code generation failed', error)
      return t('development.apitester.codegen_failed')
    }
  }, [kind, langId, request, variables])

  return (
    <div className="h-full overflow-y-auto overscroll-contain p-2" data-slot="api-tester-codegen">
      <div className="space-y-2">
        <Select
          value={langId}
          onChange={(event) => setLangId(event.target.value)}
          aria-label={t('development.apitester.codegen_select_lang')}
          className="w-60"
        >
          {LANG_GROUPS.map(([category, languages]) => (
            <optgroup key={category} label={category}>
              {languages.map((language) => (
                <option key={language.id} value={language.id}>
                  {language.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
        {oauthMissing && (
          <p role="status" className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] px-2 py-1 text-[length:var(--text-10-5)] text-[var(--warning)]">
            {t('development.apitester.codegen_oauth_missing')}
          </p>
        )}
        <CodeBlock code={code} lang={langId} label={selected?.label} />
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('development.apitester.codegen_select_lang')}>
          {CODEGEN_LANGUAGES.slice(0, 10).map((language) => (
            <Button
              key={language.id}
              size="sm"
              variant={language.id === langId ? 'secondary' : 'ghost'}
              aria-pressed={language.id === langId}
              className="px-2 text-[length:var(--text-10-5)]"
              onClick={() => setLangId(language.id)}
            >
              {language.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}
