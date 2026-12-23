import { useState } from 'react'
import { BookOpen, Loader2 } from 'lucide-react'
import type { HttpRequestConfig } from '@shared/development/api-tester/types'
import { Button } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { executeRequest } from '../lib/relay-client'
import {
  INTROSPECTION_QUERY,
  completionFields,
  parseIntrospection,
  type GraphqlSchema,
  type GraphqlSchemaField,
} from '../lib/graphql-schema'
import type { Variable } from '../lib/variables'

type SchemaTab = 'query' | 'mutation'

export function GraphqlSchemaPanel({
  request,
  variables,
  onInsert,
}: {
  request: HttpRequestConfig
  variables: Variable[]
  onInsert: (field: GraphqlSchemaField) => void
}) {
  const [schema, setSchema] = useState<GraphqlSchema | null>(null)
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(false)
  const [tab, setTab] = useState<SchemaTab>('query')

  const introspect = async () => {
    setLoading(true)
    try {
      const result = await executeRequest(
        { ...request, graphqlQuery: INTROSPECTION_QUERY, graphqlVariables: '{}', graphqlOperationName: undefined },
        { variables, followRedirects: true, timeoutMs: 30_000, kind: 'graphql' },
      )
      const parsed = result.error ? null : parseIntrospection(result.body)
      if (!parsed) {
        useUi.getState().toast({ title: t('development.apitester.graphql_introspect_failed'), tone: 'danger' })
        return
      }
      setSchema(parsed)
    } catch (error) {
      console.warn('[inkstone] API Tester GraphQL introspection failed', error)
      useUi.getState().toast({ title: t('development.apitester.graphql_introspect_failed'), tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }

  const rootName = tab === 'query' ? schema?.queryType : schema?.mutationType
  const fields = schema ? completionFields(schema, rootName ?? null, filter) : []
  const matchingTypes = schema
    ? schema.types.filter((type) => type.name.toLowerCase().includes(filter.trim().toLowerCase()))
    : []

  return (
    <div className="space-y-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" className="gap-1" disabled={loading} onClick={() => void introspect()}>
          {loading ? <Loader2 size={12} className="animate-spin" /> : <BookOpen size={12} />}
          {t('development.apitester.graphql_introspect')}
        </Button>
        <span className="min-w-0 flex-1 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
          {t('development.apitester.graphql_schema_hint')}
        </span>
      </div>
      {schema && (
        <>
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={t('development.apitester.graphql_schema_filter')}
            aria-label={t('development.apitester.graphql_schema_filter')}
            density="sm"
            className="font-mono text-[length:var(--text-11)]"
          />
          <div className="flex items-center gap-1">
            <Button size="sm" variant={tab === 'query' ? 'secondary' : 'ghost'} onClick={() => setTab('query')} disabled={!schema.queryType}>
              {schema.queryType ?? 'Query'}
            </Button>
            {schema.mutationType && (
              <Button size="sm" variant={tab === 'mutation' ? 'secondary' : 'ghost'} onClick={() => setTab('mutation')}>
                {schema.mutationType}
              </Button>
            )}
          </div>
          <div className="max-h-56 space-y-1 overflow-y-auto overscroll-contain">
            {fields.length === 0 ? (
              <p className="py-2 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.graphql_schema_empty')}
              </p>
            ) : fields.map((field) => (
              <div key={field.name} className="rounded-[var(--r-xs)] border border-[var(--border-subtle)] px-2 py-1">
                <button
                  type="button"
                  className="w-full text-left font-mono text-[length:var(--text-11)] text-[var(--text-secondary)] hover:text-[var(--accent)]"
                  title={t('development.apitester.graphql_insert_field')}
                  onClick={() => onInsert(field)}
                >
                  {field.name}
                  {field.args.length > 0 && `(${field.args.map((arg) => `${arg.name}: ${arg.type}`).join(', ')})`}
                  {field.type && `: ${field.type}`}
                </button>
                {field.description && (
                  <p className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{field.description}</p>
                )}
              </div>
            ))}
          </div>
          {matchingTypes.length > 0 && filter.trim() && (
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1">
              <p className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                {t('development.apitester.graphql_schema_types')}
              </p>
              {matchingTypes.slice(0, 20).map((type) => (
                <div key={type.name} className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                  <span className="font-mono text-[var(--text-secondary)]">{type.name}</span>
                  {type.fields.length > 0 && `: ${type.fields.map((field) => field.name).join(', ')}`}
                  {type.description && <span> — {type.description}</span>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}