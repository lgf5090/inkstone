/** WebSSH session shared state and domain method contracts. */
import type { WebsshEgressFailure, WebsshEgressMode, WebsshEgressPhase, WebsshEgressTestResult, WebsshForwardGrant, WebsshMonitorSnapshot, WebsshRegionHint, WebsshServerFrame, WebsshSessionStatus } from '@shared/webssh/types'
import type { Env } from '../../env'
import { SSHSession, type SSHSubsystemChannel } from '../ssh/session'
import type { SSHHostKeyInfo, SSHReadyInfo, SSHSessionSink, TerminalSize } from '../ssh/types'
import { SFTPClient } from '../sftp/client'
import { type WebsshOpenedConnection } from '../connection'
import { recordAudit } from '../audit'
import { WebsshSessionRecorder } from '../recording/recorder'
import { type MonitorCounters } from '../monitor/snapshot'
import type { HostKeyDecisionPending, AuthChallengePending, OutputAckPending, RuntimeConfig, ForwardGrantRow } from './webssh-session-support'
/**
 * Session state machine owned by the Durable Object (see Lifecycle/Connection/Io mixins):
 *
 *   (D1 pending) --DO attach--> connecting --SSH ready--> active
 *   connecting/active --socket drop--> detached grace (alarm deadline, D1 row stays live)
 *   detached grace --client reconnects--> active (same SSH shell, queued input replayed)
 *   detached grace --alarm/expired--> closed (close_reason reconnect_timeout)
 *   connecting/active --client close frame / idle timeout / max lifetime--> closed
 *
 * Every terminal transition goes through `finalize`, which writes the D1 row once and notifies the
 * recorder; `alarm()` only handles the detach grace deadline so eviction still reaps the session.
 */
export abstract class WebsshSessionBase {

  protected readonly ctx: DurableObjectState

  protected readonly env: Env

  protected ws: WebSocket | null = null

  protected session: SSHSession | null = null

  protected sessionId = ''

  protected userId = ''

  protected hostId = ''

  protected cols = 120

  protected rows = 40

  protected pendingResize: TerminalSize | null = null

  protected readySent = false

  protected preReadyOutput: Uint8Array[] = []

  protected preReadyBytes = 0

  protected readonly outputDecoder = new TextDecoder()

  protected bytesIn = 0

  protected bytesOut = 0

  protected exitInfo: { exitCode: number | null; signal: string | null } | null = null

  protected lastPersistedAt = 0

  protected idleTimer: ReturnType<typeof setTimeout> | null = null

  protected lifetimeTimer: ReturnType<typeof setTimeout> | null = null

  protected sessionStartedAt = 0

  protected readyInfo: SSHReadyInfo | null = null

  protected hostKeyPending: HostKeyDecisionPending | null = null

  protected authChallengePending: AuthChallengePending | null = null

  protected outputAckPending: OutputAckPending | null = null

  protected queue: Promise<void> = Promise.resolve()

  protected finalized = false

  protected initialCommand = ''

  protected credentialId = ''

  protected keyId = ''

  protected sftpClient: SFTPClient | null = null

  protected sftpChannel: SSHSubsystemChannel | null = null

  protected sftpChain: Promise<unknown> = Promise.resolve()

  protected readonly forwardGrants = new Map<string, ForwardGrantRow>()

  protected forwardChain: Promise<unknown> = Promise.resolve()

  protected forwardPending = 0

  protected recorder: WebsshSessionRecorder | null = null

  protected recordingRequested = false

  protected recordingStartPromise: Promise<void> | null = null

  protected recordingPending: Uint8Array[] = []

  protected recordingPendingBytes = 0

  protected terminalType = 'xterm-256color'

  protected monitorCounters: MonitorCounters | null = null

  protected monitorSnapshot: WebsshMonitorSnapshot | null = null

  protected monitorCachedAt = 0

  protected monitorPending: Promise<WebsshMonitorSnapshot> | null = null

  protected egressStartedAt = 0

  protected egressPhase: WebsshEgressPhase = 'connect'

  protected egressAddress = ''

  protected egressPort = 0

  protected egressMode: WebsshEgressMode = 'direct'

  protected egressRegion = ''

  protected egressVia = ''

  protected egressFailureRecorded = false

  constructor(state: DurableObjectState, env: Env) {
    this.ctx = state
    this.env = env
  }
  abstract fetch(request: Request): Promise<Response>;
  abstract handleEgressProbe(request: Request, userId: string, url: URL): Promise<Response>;
  abstract probeEgress(region: WebsshRegionHint): Promise<WebsshEgressTestResult>;
  abstract runConnection(): Promise<void>;
  abstract loadInitialSize(): Promise<void>;
  abstract assertAuthCircuit(): Promise<void>;
  abstract requestRecording(): void;
  abstract startRecording(term: string): Promise<void>;
  abstract loadRuntimeConfig(hostId?: string, openShell?: boolean): Promise<RuntimeConfig>;
  abstract openRuntimeConnection(runtime: RuntimeConfig): Promise<WebsshOpenedConnection>;
  abstract createSink(): SSHSessionSink;
  abstract onHostKey(info: SSHHostKeyInfo, hostId?: string): Promise<boolean>;
  abstract confirmFirstSeenHostKey(info: SSHHostKeyInfo): Promise<boolean>;
  abstract settleHostKeyDecision(accepted: boolean): void;
  abstract confirmAuthChallenge(challenge: {
    name: string
    instruction: string
    prompts: Array<{ text: string; echo: boolean }>
  }): Promise<string[]>;
  abstract settleAuthChallenge(responses: string[] | null): void;
  abstract onReady(info: SSHReadyInfo): Promise<void>;
  abstract emitReady(): void;
  abstract markCredentialUsed(now: number): Promise<void>;
  abstract handleSftpRequest(request: Request, sessionId: string, userId: string): Promise<Response>;
  abstract runSftp<T>(operation: () => Promise<T>): Promise<T>;
  abstract executeSftpOperation(body: Record<string, unknown>): Promise<Response>;
  abstract executeSftpUpload(body: Record<string, unknown>): Promise<Response>;
  abstract ensureSftpClient(): Promise<SFTPClient>;
  abstract disposeSftp(reason: Error): void;
  abstract handleMonitorRequest(request: Request, sessionId: string, userId: string): Promise<Response>;
  abstract executeProcessKill(body: Record<string, unknown>): Promise<Response>;
  abstract monitorSnapshotThrottled(): Promise<WebsshMonitorSnapshot>;
  abstract collectMonitor(): Promise<WebsshMonitorSnapshot>;
  abstract runMonitorExec(command: string, timeoutMs: number): Promise<{ stdout: string; stderr: string; exitCode: number | null; truncated: boolean }>;
  abstract loadActiveForwardSession(sessionId: string, userId: string): Promise<string | null>;
  abstract pruneForwardGrants(now: number): void;
  abstract forwardGrantView(grant: ForwardGrantRow): WebsshForwardGrant;
  abstract handleForwardManagement(request: Request, sessionId: string, userId: string): Promise<Response>;
  abstract handleForwardProxy(request: Request, sessionId: string, userId: string): Promise<Response>;
  abstract onOutput(data: Uint8Array): Promise<void>;
  abstract writeOutput(data: Uint8Array): Promise<void>;
  abstract settleOutputAck(bytes: number | null): void;
  abstract writeInput(text: string): void;
  abstract onClosed(reason: string, error?: Error): Promise<void>;
  abstract fail(error: unknown): Promise<void>;
  abstract describeEgressFailure(error: unknown): WebsshEgressFailure;
  abstract withRetryHint(failure: WebsshEgressFailure, code: string, error?: unknown): Promise<WebsshEgressFailure>;
  abstract regionRetryHint(): Promise<string | null>;
  abstract egressAuditFields(failure: WebsshEgressFailure): Record<string, string | number | boolean | null>;
  abstract recordConnectError(error: unknown, failure?: WebsshEgressFailure): void;
  abstract finalize(status: WebsshSessionStatus, closeReason: string, errorCode: string, errorMessage: string | undefined, closeCode: number): void;
  abstract onSocketClosed(reason: string, errorCode?: string): void;
  abstract cancelDetachGrace(): Promise<void>;
  abstract alarm(): Promise<void>;
  abstract onMessage(event: MessageEvent): void;
  abstract handleFrame(frame: Record<string, unknown>): Promise<void>;
  abstract sendFrame(frame: WebsshServerFrame): void;
  abstract touch(persist?: boolean, now?: number): number;
  abstract armIdle(): void;
  abstract armLifetime(): void;
  abstract clearIdle(): void;
  abstract clearTimers(): void;
  abstract audit(eventType: Parameters<typeof recordAudit>[1]['eventType'], input: { hostId?: string; metadata?: Record<string, string | number | boolean | null> }): Promise<void>;
}
