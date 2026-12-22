/** Shared SSH session state and domain method contracts. */
import { type SSHConnectionConfig, type SSHPacket, type SSHSessionSink, type SSHTransportSocket, type SessionKeys, normalizeConnectionConfig } from './types'
import { SSHTransport } from './transport'
import { SSHPacketParser } from './packet'
import { type Curve25519KeyPair } from './kex-curve25519'
import { SSHHMAC } from './crypto'
import { SSHChannel, type ChannelDataChunk } from './channel'
import type { Cipher, Phase, SSHSubsystemHandlers, SSHSubsystemChannel, SSHExecHandlers, SSHExecChannel, AuxHandlers, SSHDirectTCPIPHandlers, SSHDirectTCPIPChannel, AuxiliaryEntry, ChannelEntry } from './ssh-session-support'
export abstract class SSHSessionBase {

  protected readonly decoder = new TextDecoder()

  protected readonly transport = new SSHTransport()

  protected readonly parser = new SSHPacketParser()

  protected readonly shellChannel = new SSHChannel()

  /** Local channel id → channel state. Id 0 is the shell; subsystems (SFTP) start at 1. */
  protected readonly channels = new Map<number, ChannelEntry>()

  protected nextSubsystemChannelId = 1

  protected readonly config: SSHConnectionConfig

  protected readonly socket: SSHTransportSocket

  protected readonly sink: SSHSessionSink

  protected phase: Phase = 'version'

  protected versionBuffer = new Uint8Array()

  protected writer: WritableStreamDefaultWriter<Uint8Array> | null = null

  protected sendSequence = 0

  protected sendChain: Promise<void> = Promise.resolve()

  protected localKex: Uint8Array | null = null

  protected remoteKex: Uint8Array | null = null

  protected kexName: string | null = null

  protected hostKeyAlgorithm: string | null = null

  protected hostKeyFingerprint = ''

  protected hostKeyType = ''

  protected ecdhPair: CryptoKeyPair | null = null

  protected curvePair: Curve25519KeyPair | null = null

  protected clientPublic: Uint8Array | null = null

  protected sessionId: Uint8Array | null = null

  protected keys: SessionKeys | null = null

  protected cipherC2S = 'aes128-gcm@openssh.com'

  protected cipherS2C = 'aes128-gcm@openssh.com'

  protected macC2S = 'none'

  protected macS2C = 'none'

  protected encryptor: Cipher | null = null

  protected decryptor: Cipher | null = null

  protected signer: SSHHMAC | null = null

  protected verifier: SSHHMAC | null = null

  protected serverSigAlgs: string[] = []

  protected authRequestSent = false

  protected passwordAuthMethod: 'password' | 'keyboard-interactive' = 'password'

  protected keyboardInteractiveRounds = 0

  protected pendingChannelRequest: 'pty' | 'shell' | null = null

  protected inputQueue: Uint8Array[] = []

  protected queueHeadOffset = 0

  protected queuedBytes = 0

  protected flushingInput = false

  protected keepaliveTimer: ReturnType<typeof setInterval> | null = null

  protected keepalivePending = 0

  protected lastKexCompletedAt = Date.now()

  protected ignoreNextKexPacket = false

  protected rekeyActive = false

  protected handshakeTimer: ReturnType<typeof setTimeout> | null = null

  protected rekeyTimer: ReturnType<typeof setTimeout> | null = null

  protected exitCode: number | null = null

  protected exitSignal: string | null = null

  protected readTask: Promise<void> | null = null

  protected reader: ReadableStreamDefaultReader<Uint8Array> | null = null

  protected closedReported = false

  constructor(socket: SSHTransportSocket, config: SSHConnectionConfig, sink: SSHSessionSink) {
    this.socket = socket
    this.config = normalizeConnectionConfig(config)
    this.sink = sink
  }
  abstract start(): Promise<void>;
  abstract write(data: Uint8Array): void;
  abstract resize(cols: number, rows: number): Promise<void>;
  abstract openSubsystem(name: string, handlers: SSHSubsystemHandlers): Promise<SSHSubsystemChannel>;
  abstract openForward(host: string, port: number, handlers: SSHDirectTCPIPHandlers): Promise<SSHDirectTCPIPChannel>;
  abstract openAuxiliaryChannel(kind: 'subsystem' | 'exec' | 'tcpip', name: string, handlers: AuxHandlers, buildOpen: (channel: SSHChannel, localId: number) => Uint8Array, command?: string): Promise<SSHSubsystemChannel>;
  abstract openExec(command: string, handlers: SSHExecHandlers): Promise<SSHExecChannel>;
  abstract close(): void;
  abstract waitForReadLoop(): Promise<void>;
  abstract clearTimers(): void;
  abstract readLoop(): Promise<void>;
  abstract consume(data: Uint8Array): Promise<void>;
  abstract startKex(): Promise<void>;
  abstract processPackets(): Promise<void>;
  abstract handlePacket(packet: SSHPacket): Promise<void>;
  abstract handleKex(type: number, payload: Uint8Array): Promise<void>;
  abstract sendEcdhInit(): Promise<void>;
  abstract handleEcdhReply(payload: Uint8Array): Promise<void>;
  abstract confirmHostKey(fingerprint: string, expectedFingerprint?: string): Promise<boolean>;
  abstract isClosed(): boolean;
  abstract verifyHostSignature(hostKey: Uint8Array, signature: Uint8Array, hash: Uint8Array): Promise<boolean>;
  abstract enableOutboundEncryption(): Promise<void>;
  abstract enableInboundEncryption(): Promise<void>;
  abstract handleAuth(type: number, payload: Uint8Array): Promise<void>;
  abstract handleChannel(type: number, payload: Uint8Array, sequence: number): Promise<void>;
  abstract handleShellChannel(type: number, payload: Uint8Array, channel: SSHChannel, sequence: number): Promise<void>;
  abstract handleAuxiliaryChannel(type: number, payload: Uint8Array, entry: AuxiliaryEntry, sequence: number): Promise<void>;
  abstract notifyAuxiliaryClosed(entry: AuxiliaryEntry): void;
  abstract markAuxiliaryReady(entry: AuxiliaryEntry): void;
  abstract writeAuxiliary(entry: AuxiliaryEntry, data: Uint8Array): Promise<void>;
  abstract drainAuxiliary(entry: AuxiliaryEntry): Promise<void>;
  abstract resolveAuxiliaryWaiters(entry: AuxiliaryEntry): void;
  abstract rejectAuxiliaryWaiters(entry: AuxiliaryEntry, error: unknown): void;
  abstract closeAuxiliary(entry: AuxiliaryEntry): Promise<void>;
  abstract failAuxiliary(entry: AuxiliaryEntry, error: unknown): void;
  abstract removeAuxiliary(entry: AuxiliaryEntry): void;
  abstract failAuxiliaryChannels(error: Error): void;
  abstract handleChannelRequest(channel: SSHChannel, payload: Uint8Array, entry?: AuxiliaryEntry): Promise<void>;
  abstract markReady(): void;
  abstract sendUnimplemented(sequence: number): Promise<void>;
  abstract rejectChannelOpen(payload: Uint8Array): Promise<void>;
  abstract readUint32Field(bytes: Uint8Array, offset: number): { value: number; next: number };
  abstract handleGlobalRequest(payload: Uint8Array): Promise<void>;
  abstract startRekey(): Promise<void>;
  abstract startKeepalive(): void;
  abstract flushInput(): Promise<void>;
  abstract adjustLocalWindow(channel: SSHChannel): Promise<void>;
  abstract sendPlain(payload: Uint8Array): Promise<void>;
  abstract sendEncrypted(payload: Uint8Array): Promise<void>;
  abstract sendChannelData(channel: SSHChannel, chunk: ChannelDataChunk): Promise<void>;
  abstract serialSend(operation: () => Promise<void>): Promise<void>;
  abstract writePacket(data: Uint8Array): Promise<void>;
  abstract readBytes(bytes: Uint8Array, offset: number): { value: Uint8Array; next: number };
  abstract readString(bytes: Uint8Array, offset: number): { value: string; next: number };
  abstract sshEcdsaToRaw(signature: Uint8Array, coordinateBytes: number): Uint8Array;
  abstract base64(bytes: Uint8Array): string;
  abstract base64UrlUnsigned(bytes: Uint8Array): string;
  abstract validateDisconnect(payload: Uint8Array): void;
  abstract validateDebug(payload: Uint8Array): void;
  abstract validateAuthFailure(payload: Uint8Array): { methods: string[]; partialSuccess: boolean };
  abstract isHostKeyAlgorithmCompatible(negotiated: string | null, keyType: string): boolean;
  abstract finish(reason: string): void;
  abstract fail(error: unknown): void;
}
