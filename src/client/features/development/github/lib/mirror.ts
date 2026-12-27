import type { GithubMirrorProbeResult, GithubMirrorSource } from '@shared/development/github/types'

export function normalizeMirrorUrl(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  return url.href.replace(/\/+$/, '')
}

export function resolveMirror(
  mirrors: readonly GithubMirrorSource[],
  currentId: string | null | undefined,
): GithubMirrorSource | null {
  const enabled = mirrors.filter((mirror) => mirror.enabled)
  return enabled.find((mirror) => mirror.id === currentId) ?? enabled[0] ?? null
}

export function fastestMirror(
  mirrors: readonly GithubMirrorSource[],
  probes: readonly GithubMirrorProbeResult[] = [],
): GithubMirrorSource | null {
  const enabled = mirrors.filter((mirror) => mirror.enabled)
  const probeById = new Map(probes.map((probe) => [probe.id, probe]))
  const candidates = enabled
    .map((mirror) => ({ mirror, probe: probeById.get(mirror.id) }))
    .filter((entry): entry is { mirror: GithubMirrorSource; probe: GithubMirrorProbeResult } =>
      Boolean(entry.probe?.ok) && typeof entry.probe?.latencyMs === 'number')
    .sort((a, b) => (a.probe.latencyMs ?? Number.MAX_SAFE_INTEGER) - (b.probe.latencyMs ?? Number.MAX_SAFE_INTEGER))
  return candidates[0]?.mirror ?? null
}
