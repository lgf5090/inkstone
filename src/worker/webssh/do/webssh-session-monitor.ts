/** Session monitoring and process control methods. */
import type { WebsshMonitorKillResult, WebsshMonitorSnapshot } from '@shared/webssh/types'
import { type SSHExecChannel } from '../ssh/session'
import { SSHSessionError } from '../ssh/errors'
import { parseMonitorOutput, WEBSSH_MONITOR_COMMAND } from '../monitor/snapshot'
import { MONITOR_CACHE_MS, MONITOR_EXEC_TIMEOUT_MS, MONITOR_OUTPUT_LIMIT, failureMessage, sftpJson, sftpJsonError } from './webssh-session-support'
import { WebsshSessionSftp } from './webssh-session-sftp'
export abstract class WebsshSessionMonitor extends WebsshSessionSftp {

  // ---- Monitor side channel ---------------------------------------------------------------

  /**
   * The monitor REST surface reaches this object through the Worker binding. Each request re-reads
   * the session row so a closed or foreign session answers 404/409 before any exec channel opens.
   */
  async handleMonitorRequest(request: Request, sessionId: string, userId: string): Promise<Response> {
    if (request.method !== 'POST') return sftpJsonError(405, 'method_not_allowed', 'Monitor operations are POST-only')
    const row = await this.env.DB.prepare(
      `SELECT status, host_id FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, userId)
      .first<{ status: string; host_id: string }>()
    if (!row) return sftpJsonError(404, 'not_found', 'That session does not exist')
    if (row.status !== 'active' || this.finalized || !this.session) {
      return sftpJsonError(409, 'session_not_ready', 'The SSH session is not active')
    }
    this.sessionId = sessionId
    this.userId = userId
    this.hostId = row.host_id
    this.touch()

    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body')
      body = parsed as Record<string, unknown>
    } catch {
      return sftpJsonError(400, 'bad_request', 'The monitor operation body must be a JSON object')
    }

    try {
      if (body.op === 'snapshot') return sftpJson(await this.monitorSnapshotThrottled())
      if (body.op === 'kill') return await this.executeProcessKill(body)
      return sftpJsonError(400, 'bad_request', 'Unsupported monitor operation')
    } catch (error) {
      const status = error instanceof SSHSessionError ? 409 : 502
      return sftpJsonError(status, error instanceof SSHSessionError ? error.code : 'monitor_unavailable', failureMessage(error))
    }
  }

  async executeProcessKill(body: Record<string, unknown>): Promise<Response> {
    const pid = Number(body.pid)
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid > 2147483647) {
      return sftpJsonError(400, 'invalid_pid', 'The process id must be an integer above 1')
    }
    const result = await this.runMonitorExec(`kill -TERM ${pid}`, 5_000)
    await this.audit('process_kill', {
      hostId: this.hostId,
      metadata: {
        pid,
        exitCode: result.exitCode,
        stderr: result.stderr.slice(0, 480),
      },
    })
    this.monitorSnapshot = null
    this.monitorCachedAt = 0
    const payload: WebsshMonitorKillResult = {
      ok: true,
      pid,
      exitCode: result.exitCode,
      stderr: result.stderr.trim().slice(0, 480),
    }
    return sftpJson(payload)
  }

  /** At most one exec channel per three seconds per session; concurrent callers share the sample. */
  async monitorSnapshotThrottled(): Promise<WebsshMonitorSnapshot> {
    const now = Date.now()
    if (this.monitorSnapshot && now - this.monitorCachedAt < MONITOR_CACHE_MS) return this.monitorSnapshot
    if (this.monitorPending) return this.monitorPending
    const pending = this.collectMonitor()
      .then((snapshot) => {
        this.monitorSnapshot = snapshot
        this.monitorCachedAt = Date.now()
        return snapshot
      })
      .finally(() => {
        this.monitorPending = null
      })
    this.monitorPending = pending
    return pending
  }

  async collectMonitor(): Promise<WebsshMonitorSnapshot> {
    const result = await this.runMonitorExec(WEBSSH_MONITOR_COMMAND, MONITOR_EXEC_TIMEOUT_MS)
    const now = Date.now()
    const parsed = parseMonitorOutput(result.stdout, now, this.monitorCounters)
    this.monitorCounters = parsed.counters
    if (result.truncated) parsed.processes.truncated = true
    return {
      sampledAt: now,
      resources: parsed.resources,
      network: parsed.network,
      processes: parsed.processes,
      containers: parsed.containers,
    }
  }

  /**
   * Runs one command on a fresh exec channel and collects its stdout/stderr up to a byte cap. The
   * channel is closed when the cap or timeout is reached, so a slow `docker stats` cannot pin it.
   */
  runMonitorExec(
    command: string,
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null; truncated: boolean }> {
    const session = this.session
    if (!session) return Promise.reject(new SSHSessionError('channel_rejected', 'The SSH session is not connected'))
    return new Promise((resolve, reject) => {
      let channel: SSHExecChannel | null = null
      let settled = false
      let stdout = ''
      let stderr = ''
      let bytes = 0
      let exitCode: number | null = null
      let truncated = false
      const decoder = new TextDecoder()
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (hardTimer) clearTimeout(hardTimer)
        if (error) reject(error)
        else resolve({ stdout: `${stdout}${decoder.decode()}`, stderr, exitCode, truncated })
      }
      let hardTimer: ReturnType<typeof setTimeout> | null = null
      const timer = setTimeout(() => {
        truncated = true
        void channel?.close().catch(() => undefined)
        hardTimer = setTimeout(() => finish(), 1_500)
      }, timeoutMs)
      const append = (text: string, target: 'stdout' | 'stderr') => {
        bytes += text.length
        if (bytes > MONITOR_OUTPUT_LIMIT) {
          truncated = true
          void channel?.close().catch(() => undefined)
          return
        }
        if (target === 'stdout') stdout += text
        else stderr += text
      }
      void session.openExec(command, {
        onData: (data) => append(decoder.decode(data, { stream: true }), 'stdout'),
        onExtendedData: (data) => append(new TextDecoder().decode(data), 'stderr'),
        onExit: (code) => {
          exitCode = code
        },
        onClose: () => finish(),
      }).then((opened) => {
        if (settled) {
          void opened.close().catch(() => undefined)
          return
        }
        channel = opened
      }).catch((error) => finish(error))
    })
  }
}
