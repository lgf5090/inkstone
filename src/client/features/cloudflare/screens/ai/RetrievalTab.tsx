/**
 * Retrieval helpers: embeddings for indexing and reranking for ordering search results.
 *
 * Both sections are deliberately stateless: paste text, get vectors or scores, copy them elsewhere.
 * A vector preview is truncated because a 1024-dimension vector does not belong in a table cell.
 */
import { useState } from 'react'
import { Button } from '../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { cfErrorText } from '../../api/client'
import { aiApi, type AiEmbeddingResponse, type AiRerankResponse } from '../../api/ai'
import { useCfT } from '../../i18n'
import { AiError, AiPanel } from './AiPanel'

const MODELS = [
  { value: '@cf/baai/bge-small-en-v1.5', label: 'bge-small (384)' },
  { value: '@cf/baai/bge-base-en-v1.5', label: 'bge-base (768)' },
  { value: '@cf/baai/bge-large-en-v1.5', label: 'bge-large (1024)' },
  { value: '@cf/baai/bge-m3', label: 'bge-m3 (1024)' },
]

function splitLines(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

export function RetrievalTab() {
  const t = useCfT()
  const [model, setModel] = useState(MODELS[0]!.value)
  const [inputs, setInputs] = useState('')
  const [embedding, setEmbedding] = useState<AiEmbeddingResponse | null>(null)
  const [embeddingError, setEmbeddingError] = useState('')
  const [embeddingBusy, setEmbeddingBusy] = useState(false)

  const [query, setQuery] = useState('')
  const [documents, setDocuments] = useState('')
  const [topN, setTopN] = useState('5')
  const [rerank, setRerank] = useState<AiRerankResponse | null>(null)
  const [rerankError, setRerankError] = useState('')
  const [rerankBusy, setRerankBusy] = useState(false)

  async function runEmbeddings(): Promise<void> {
    const texts = splitLines(inputs)
    if (texts.length === 0 || embeddingBusy) return
    setEmbeddingBusy(true)
    setEmbeddingError('')
    try {
      setEmbedding(await aiApi.embeddings({ input: texts, model }))
    } catch (failure) {
      setEmbeddingError(cfErrorText(failure))
    } finally {
      setEmbeddingBusy(false)
    }
  }

  async function runRerank(): Promise<void> {
    const docs = splitLines(documents)
    if (!query.trim() || docs.length === 0 || rerankBusy) return
    setRerankBusy(true)
    setRerankError('')
    try {
      setRerank(await aiApi.rerank({
        query: query.trim(),
        documents: docs,
        ...(topN.trim() ? { top_n: Number(topN) } : {}),
      }))
    } catch (failure) {
      setRerankError(cfErrorText(failure))
    } finally {
      setRerankBusy(false)
    }
  }

  const docs = splitLines(documents)

  return (
    <div className="space-y-3">
      <AiPanel
        title={t('cloudflare.ai_retrieval.embedding_title')}
        actions={(
          <Button size="sm" variant="primary" loading={embeddingBusy} disabled={!inputs.trim()} onClick={() => void runEmbeddings()}>
            {t('cloudflare.ai_retrieval.embedding_run')}
          </Button>
        )}
      >
        <div className="space-y-3">
          <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_retrieval.embedding_hint')}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[16rem_minmax(0,1fr)]">
            <Field label={t('cloudflare.ai_retrieval.model')}>
              <SelectMenu label={t('cloudflare.ai_retrieval.model')} value={model} options={MODELS} onChange={setModel} />
            </Field>
            <Field label={t('cloudflare.ai_retrieval.inputs')}>
              <Textarea value={inputs} rows={4} onChange={(event) => setInputs(event.target.value)} placeholder={t('cloudflare.ai_retrieval.inputs_placeholder')} />
            </Field>
          </div>
          {embeddingError ? <AiError message={embeddingError} /> : null}
          {embedding ? (
            <div className="space-y-1">
              <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {t('cloudflare.ai_retrieval.embedding_summary', {
                  count: embedding.data.length,
                  dimensions: embedding.data[0]?.embedding.length ?? 0,
                })}
              </p>
              <ul className="space-y-1">
                {embedding.data.map((row) => (
                  <li key={row.index} className="min-w-0 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2 py-1 font-mono text-[length:var(--text-10-5)] break-all">
                    #{row.index}: [{row.embedding.slice(0, 8).map((value) => value.toFixed(3)).join(', ')}…]
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </AiPanel>

      <AiPanel
        title={t('cloudflare.ai_retrieval.rerank_title')}
        actions={(
          <Button size="sm" variant="primary" loading={rerankBusy} disabled={!query.trim() || docs.length === 0} onClick={() => void runRerank()}>
            {t('cloudflare.ai_retrieval.rerank_run')}
          </Button>
        )}
      >
        <div className="space-y-3">
          <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_retrieval.rerank_hint')}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
            <Field label={t('cloudflare.ai_retrieval.query')}>
              <Input value={query} onChange={(event) => setQuery(event.target.value)} />
            </Field>
            <Field label={t('cloudflare.ai_retrieval.top_n')}>
              <Input type="number" min={1} value={topN} onChange={(event) => setTopN(event.target.value)} />
            </Field>
          </div>
          <Field label={t('cloudflare.ai_retrieval.documents')} hint={t('cloudflare.ai_retrieval.documents_hint')}>
            <Textarea value={documents} rows={5} onChange={(event) => setDocuments(event.target.value)} />
          </Field>
          {rerankError ? <AiError message={rerankError} /> : null}
          {rerank ? (
            <ul className="divide-y divide-[var(--border-subtle)]">
              {rerank.results.map((row) => (
                <li key={row.index} className="flex items-start justify-between gap-3 py-1.5 text-[length:var(--text-12)]">
                  <span className="min-w-0 flex-1 break-words">{docs[row.index] ?? `#${row.index}`}</span>
                  <span className="shrink-0 tabular-nums text-[var(--accent)]">{row.relevance_score.toFixed(4)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </AiPanel>
    </div>
  )
}
