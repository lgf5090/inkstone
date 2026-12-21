
import { SSHAESCTRCipher, SSHAESGCMCipher } from './crypto'
import { SSHChannel } from './channel'

export type Cipher = SSHAESGCMCipher | SSHAESCTRCipher

export type Phase = 'version' | 'kex' | 'host-confirm' | 'auth' | 'pty' | 'shell' | 'ready' | 'closed'

export const LOCAL_WINDOW_THRESHOLD = 512 * 1024

export const MAX_VERSION_BYTES = 8192

export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 20_000

export const HOST_CONFIRM_TIMEOUT_MS = 30_000

export const KEEPALIVE_INTERVAL_MS = 25_000

export const REKEY_INTERVAL_MS = 30 * 60_000

export const MAX_KEEPALIVE_PENDING = 3

export const SUBSYSTEM_OPEN_TIMEOUT_MS = 30_000

export const KEEPALIVE_NAME = new TextEncoder().encode('keepalive@openssh.com')

export interface SSHSubsystemHandlers {
  onData(data: Uint8Array): void
  onEof?(): void
  onClose?(): void
}

export interface SSHSubsystemChannel {
  readonly localId: number
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
}

export interface SSHExecHandlers {
  onData(data: Uint8Array): void
  onExtendedData?(data: Uint8Array): void
  onExit?(exitCode: number | null, signal: string | null): void
  onEof?(): void
  onClose?(): void
}

export interface SSHExecChannel {
  readonly localId: number
  close(): Promise<void>
}

export interface AuxHandlers {
  onData(data: Uint8Array): void
  onExtendedData?(data: Uint8Array): void
  onExit?(exitCode: number | null, signal: string | null): void
  onEof?(): void
  onClose?(): void
}

export type SSHDirectTCPIPHandlers = SSHSubsystemHandlers

export type SSHDirectTCPIPChannel = SSHSubsystemChannel

export interface ShellEntry {
  kind: 'shell'
  channel: SSHChannel
}

export interface AuxiliaryEntry {
  kind: 'subsystem' | 'exec' | 'tcpip'
  localId: number
  /** Empty for exec channels. */
  name: string
  /** Empty for subsystem channels. */
  command: string
  channel: SSHChannel
  handlers: AuxHandlers
  stage: 'opening' | 'requesting' | 'ready' | 'closed'
  openResolve: (() => void) | null
  openReject: ((error: Error) => void) | null
  timer: ReturnType<typeof setTimeout> | null
  queue: Uint8Array[]
  headOffset: number
  flushing: boolean
  waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }>
  exitCode: number | null
  exitSignal: string | null
  closeNotified: boolean
}

export type ChannelEntry = ShellEntry | AuxiliaryEntry

