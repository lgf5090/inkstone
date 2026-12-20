/**
 * Pieces shared by the Network & routing panels: the enabled/disabled badge and the reloadable
 * loader hook each tab uses to own its loading, empty and error states.
 */
import { useEffect, useState } from 'react'
import { Badge } from '../../../../components/primitives'
import { cfErrorText } from '../../api/client'
import { useCfT } from '../../i18n'

export function BadgeForEnabled({ enabled }: { enabled: boolean }) {
  const tcf = useCfT()
  return (
    <Badge tone={enabled ? 'success' : 'neutral'}>
      {enabled ? tcf('cloudflare.network.enabled') : tcf('cloudflare.network.disabled')}
    </Badge>
  )
}

export function useNetworkLoad<T>(loader: () => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    loader()
      .then((value) => { if (!cancelled) setData(value) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [key, nonce])
  return { data, loading, error, reload: () => setNonce((value) => value + 1) }
}
