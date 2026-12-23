export type CerthubMetricLevel = 'info' | 'warn' | 'error'
type CerthubMetricValue = string | number | boolean | undefined

function redactMetricText(value: string): string {
  return value
    .replace(/([?&](?:key|token|api_key|access_token|sig|signature)=)[^&\s]*/gi, '$1***')
    .replace(/(Bearer\s+)\S+/gi, '$1***')
    .slice(0, 300)
}

export function certhubMetric(
  level: CerthubMetricLevel,
  event: string,
  fields: Record<string, CerthubMetricValue> = {},
): void {
  const payload: Record<string, string | number | boolean> = { source: 'certhub', event }
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    payload[key] = typeof value === 'string' ? redactMetricText(value) : value
  }
  const line = JSON.stringify(payload)
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}