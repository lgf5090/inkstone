import { useEffect, useState } from 'react'
import { Download, Trash2 } from 'lucide-react'
import type { CalculatorAsset } from '@shared/tools/calculator/types'
import { Button, buttonClass } from '../../../../components/primitives'
import { Modal } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { calculatorApi } from '../api'
import { calcT } from '../lib/calc-i18n'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function GraphAssetsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [assets, setAssets] = useState<CalculatorAsset[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void calculatorApi.listAssets('graph_png')
      .then((items) => { if (!cancelled) setAssets(items) })
      .catch(() => { if (!cancelled) setError(calcT('tools.calculator.graph.asset_load_failed')) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [open, refreshToken])

  const removeAsset = (id: string) => {
    setDeletingId(id)
    void calculatorApi.deleteAsset(id)
      .then(() => {
        setAssets((current) => current.filter((asset) => asset.id !== id))
        useUi.getState().toast({ title: calcT('tools.calculator.graph.asset_deleted'), tone: 'success' })
      })
      .catch(() => useUi.getState().toast({ title: calcT('tools.calculator.graph.asset_delete_failed'), tone: 'danger' }))
      .finally(() => setDeletingId(null))
  }

  return (
    <Modal open={open} onClose={onClose} title={calcT('tools.calculator.graph.assets')} width={520}>
      <div className="space-y-3">
        {loading && <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">…</p>}
        {error && (
          <div role="alert" className="flex items-center justify-between gap-3 text-[length:var(--text-12)] text-[var(--danger)]">
            <span>{error}</span>
            <Button size="sm" className="min-h-11" onClick={() => setRefreshToken((value) => value + 1)}>
              {calcT('tools.calculator.common.retry')}
            </Button>
          </div>
        )}
        {!loading && !error && assets.length === 0 && (
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{calcT('tools.calculator.graph.assets_empty')}</p>
        )}
        {assets.length > 0 && (
          <ul className="space-y-2">
            {assets.map((asset) => (
              <li key={asset.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                <div className="min-w-0">
                  <div className="truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{asset.id}</div>
                  <div className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {new Date(asset.createdAt).toLocaleString()} · {formatSize(asset.fileSize)}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <a
                    href={calculatorApi.assetUrl(asset.id)}
                    download={`calculator-graph-${asset.id}.png`}
                    className={buttonClass({ size: 'sm', className: 'min-h-11' })}
                  >
                    <Download size={14} />
                    {calcT('tools.calculator.graph.asset_download')}
                  </a>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-11"
                    loading={deletingId === asset.id}
                    disabled={deletingId !== null}
                    onClick={() => removeAsset(asset.id)}
                  >
                    <Trash2 size={14} />
                    {calcT('tools.calculator.graph.asset_delete')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
