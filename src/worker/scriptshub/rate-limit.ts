const WINDOW_SECONDS = 60
const REQUESTS_PER_WINDOW = 120
export const SCRIPTSHUB_IP_REQUESTS_PER_WINDOW = 600

export async function consumeScriptsHubRateLimit(
  db: D1Database,
  userId: string,
  scope: string,
  now = Date.now(),
  requestsPerWindow = REQUESTS_PER_WINDOW,
): Promise<{ allowed: boolean; retryAfter: number }> {
  const windowStart = Math.floor(now / 1000 / WINDOW_SECONDS) * WINDOW_SECONDS
  const row = await db.prepare(
    `INSERT INTO scriptshub_rate_limits (user_id, scope, window_start, count)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(user_id, scope, window_start) DO UPDATE SET count = count + 1
     RETURNING count`,
  ).bind(userId, scope.slice(0, 80), windowStart).first<{ count: number }>()
  const count = Number(row?.count ?? 0)
  return {
    allowed: count <= requestsPerWindow,
    retryAfter: count <= requestsPerWindow ? 0 : Math.max(1, windowStart + WINDOW_SECONDS - Math.floor(now / 1000)),
  }
}
