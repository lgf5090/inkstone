import { useEffect, useState } from 'react'
import type { ScriptAsset } from '@shared/scriptshub/types'
import { scriptshubApi } from './api'

export function useSnippetAssets(snippetId: string) {
  const [assets, setAssets] = useState<ScriptAsset[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    void scriptshubApi.assets(snippetId).then((response) => {
      if (!alive) return
      setAssets(response.assets)
    }).catch((error: unknown) => {
      if (!alive) return
      setAssets([])
      setError(error instanceof Error ? error.message : String(error))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [reloadToken, snippetId])
  return { assets, setAssets, loading, error, busy, setBusy, reload: () => setReloadToken((value) => value + 1) }
}
