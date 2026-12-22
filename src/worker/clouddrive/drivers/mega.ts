/**
 * MEGA account driver.
 *
 * Ported from `OpenList-Worker/src/backend/drivers/mega` plus the public MEGA protocol as
 * implemented by megajs. The upstream reference only listed nodes with the server-provided
 * (still encrypted) names and had no crypto; this driver performs the real client-side crypto:
 *
 *   login:  PBKDF2-SHA512 (v2) or the 65536-round AES-ECB key loop (v1)
 *           -> user hash / session id (RSA-1024 PKCS#1 block) / master key
 *   nodes:  master key -> folder key -> file key chain (AES-ECB key wrapping)
 *           -> AES-CBC attributes ("MEGA{...json}")
 *   read:   AES-CTR (key = k[0..16] XOR k[16..32], nonce = k[16..24]) over the `g` URL
 *   write:  AES-CTR + MEGA MAC, node key wrapped with the parent folder key
 *
 * Only WebCrypto and the pure-JS `@noble/ciphers` / `@noble/hashes` primitives are used; no
 * Node-only APIs (no `node:crypto`, no Buffer).
 */
import { ctr } from '@noble/ciphers/aes.js'

import { pbkdf2 } from '@noble/hashes/pbkdf2.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { findCloudDriveDriver } from '@shared/clouddrive/drivers'
import {
  DriverError,
  asBytes,
  driverEntryMime,
  type DriverContext,
  type DriverEntry,
  type DriverListOptions,
  type DriverListResult,
  type DriverUploadOptions,
  type MountDriver,
} from './contract'
import {
  HttpDriverBase,
  driverFileName,
  driverParentPath,
  driverPath,
} from './http'
import type { MegaRawNode, MegaNode, MegaSessionUser, MegaGResponse, MegaUploadSlot, MegaListResponse, RsaPrivateKey } from './mega-crypto'
import { API_BASE, DEFAULT_NODE_TYPE_DRIVE, NODE_TYPE_FILE, NODE_TYPE_FOLDER, NODE_TYPE_TRASH, SNAPSHOT_TTL_MS, ENCRYPT_CHUNK, utf8, concat, base64UrlEncode, base64UrlDecode, aesEcbEncrypt, aesEcbDecrypt, aesCbcEncrypt, aesCbcDecrypt, prepareKey, stringHash, MegaMac, mergeKeyMac, unmergeKeyMac, counterBlock, MegaCtrDecryptor, packAttributes, unpackAttributes, parseRsaPrivateKey, rsaDecrypt, totpFromSecret, errorForCode, parseUploadHandle } from './mega-crypto'

/** AES-128 ECB, one block, no padding. */

/** MEGA wraps keys with AES-128 ECB; the payload is always block aligned. */

/** AES-CBC with a zero IV, no padding; inputs are already 16-byte multiples. */

/** MEGA's legacy `prepareKey`: 65536 rounds of four AES-ECB passes over the password words. */

/** MEGA's v1 `stringhash`: an AES-ECB based 64-bit hash over the (lowercased) email. */

/** MEGA's node MAC: AES-ECB over the XOR-chain, condensed to eight bytes. */

/** Counter block for AES-CTR at a given block offset: 8-byte nonce + 8-byte big-endian counter. */

/** Stateful decryptor that keeps block alignment across arbitrarily sized stream chunks. */

/**
 * MEGA stores the account RSA key as four MPIs: p, q, d and p^-1 mod q. The leading AES-ECB
 * layer has already been removed by the caller.
 */

class MegaDriver extends HttpDriverBase implements MountDriver {
  readonly definition = findCloudDriveDriver('mega')!
  readonly capabilities = this.definition.capabilities

  private sid = ''
  private masterKey: Uint8Array = new Uint8Array(0)
  private rsa: RsaPrivateKey | null = null
  private userHandle = ''
  private sequence = Math.floor(Math.random() * 0x0fffffff)
  private rawNodes: MegaRawNode[] = []
  private readonly rawByHandle = new Map<string, MegaRawNode>()
  private readonly rawChildren = new Map<string, MegaRawNode[]>()
  private readonly phByHandle = new Map<string, string>()
  private readonly nodeCache = new Map<string, MegaNode>()
  private readonly keyCache = new Map<string, Uint8Array | null>()
  private readonly childrenCache = new Map<string, MegaNode[]>()
  private accountRoot = ''
  private rootPathHandle = ''
  private nodesLoadedAt = 0

  private credential(key: string): string {
    return this.ctx.credentials[key] ?? ''
  }

  private nextSequence(): number {
    this.sequence = (this.sequence + 1) % 0x10000000
    return this.sequence
  }

  /** One `/cs` call. Negative MEGA result codes are part of the HTTP 200 body. */
  private async apiRaw<T>(request: Record<string, unknown>): Promise<T> {
    const query = new URLSearchParams({ id: String(this.nextSequence()) })
    if (this.sid) query.set('sid', this.sid)
    const payload = await this.json<unknown>(`${API_BASE}?${query.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([request]),
    })
    const value = Array.isArray(payload) ? payload[0] : payload
    if (typeof value === 'number') {
      if (value < 0) throw errorForCode(value)
      throw DriverError.upstream(`MEGA API answered an unexpected value: ${value}`)
    }
    if (!value || typeof value !== 'object') {
      throw DriverError.upstream('MEGA returned an empty response')
    }
    return value as T
  }

  /**
   * Runs one authenticated unit of work. A failed initial login would otherwise bypass the base
   * class retry hook, so it is marked here too.
   */
  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await this.withAuth(work)
    } catch (error) {
      if (error instanceof DriverError && error.kind === 'auth') {
        await this.ctx.markNeedsReauth(error.message)
      }
      throw error
    }
  }

  protected async login(force: boolean): Promise<void> {
    if (!force && this.sid && this.masterKey.length === 16) return
    this.sid = ''
    this.masterKey = new Uint8Array(0)
    this.rsa = null
    this.nodeCache.clear()
    this.keyCache.clear()
    this.childrenCache.clear()
    this.nodesLoadedAt = 0

    const email = this.configText('email').trim()
    const password = this.credential('password')
    if (!email) throw DriverError.auth('MEGA needs the email config field')
    if (!password) throw DriverError.auth('MEGA needs the password credential')

    const normalizedEmail = email.toLowerCase()
    let aesKey: Uint8Array
    let userHash: string

    const account = await this.apiRaw<{ v?: number; s?: string }>({ a: 'us0', user: normalizedEmail })
    if (account.v === 2) {
      if (typeof account.s !== 'string' || !account.s) {
        throw DriverError.upstream('MEGA did not return the v2 login salt')
      }
      const salt = base64UrlDecode(account.s)
      const derived = pbkdf2(sha512, utf8.encode(password), salt, { c: 100000, dkLen: 32 })
      aesKey = derived.subarray(0, 16)
      userHash = base64UrlEncode(derived.subarray(16, 32))
    } else {
      aesKey = prepareKey(password)
      userHash = base64UrlEncode(stringHash(aesKey, normalizedEmail))
    }

    const request: Record<string, unknown> = { a: 'us', user: normalizedEmail, uh: userHash }
    const code = this.credential('twoFaCode').trim()
    const secret = this.credential('twoFaSecret').trim()
    const mfa = code || (secret ? await totpFromSecret(secret) : '')
    if (mfa) request.mfa = mfa

    const auth = await this.apiRaw<{ k?: string; csid?: string; privk?: string; tsid?: string }>(request)
    if (typeof auth.tsid === 'string' && auth.tsid) {
      this.sid = auth.tsid
    } else {
      if (typeof auth.k !== 'string' || typeof auth.csid !== 'string' || typeof auth.privk !== 'string') {
        throw DriverError.auth(
          'MEGA login failed. Check the password; if the account has two-factor authentication, ' +
          'provide the twoFaCode credential (or twoFaSecret).',
        )
      }
      this.masterKey = aesEcbDecrypt(aesKey, base64UrlDecode(auth.k)).subarray(0, 16)
      const privateKeyBlock = aesEcbDecrypt(aesKey, base64UrlDecode(auth.privk))
      this.rsa = parseRsaPrivateKey(privateKeyBlock)
      if (!this.rsa) throw DriverError.auth('MEGA returned an unreadable RSA private key; the password is likely wrong')
      const sessionId = rsaDecrypt(base64UrlDecode(auth.csid), this.rsa).subarray(0, 43)
      this.sid = base64UrlEncode(sessionId)
    }

    if (this.masterKey.length !== 16) {
      throw DriverError.auth('MEGA login did not yield a usable master key')
    }

    const user = await this.apiRaw<MegaSessionUser>({ a: 'ug' })
    this.userHandle = typeof user.u === 'string' ? user.u : ''
    await this.loadNodes()
  }

  private async loadNodes(force = false): Promise<void> {
    if (!force && this.nodesLoadedAt && Date.now() - this.nodesLoadedAt < SNAPSHOT_TTL_MS) return
    const snapshot = await this.apiRaw<MegaListResponse>({ a: 'f', c: 1 })
    if (!Array.isArray(snapshot.f)) throw DriverError.upstream('MEGA did not return a node snapshot')

    this.rawNodes = snapshot.f
    this.rawByHandle.clear()
    this.rawChildren.clear()
    for (const raw of this.rawNodes) {
      this.rawByHandle.set(raw.h, raw)
      if (raw.p) {
        const siblings = this.rawChildren.get(raw.p) ?? []
        siblings.push(raw)
        this.rawChildren.set(raw.p, siblings)
      }
    }
    this.phByHandle.clear()
    for (const shared of snapshot.ph ?? []) this.phByHandle.set(shared.h, shared.ph)

    this.accountRoot = ''
    const driveRoot = this.rawNodes.find((raw) => raw.t === DEFAULT_NODE_TYPE_DRIVE)
    if (driveRoot) this.accountRoot = driveRoot.h
    if (!this.accountRoot) throw DriverError.upstream('MEGA did not return the Cloud Drive root node')

    this.nodeCache.clear()
    this.keyCache.clear()
    this.childrenCache.clear()
    this.walkNode(this.accountRoot)

    const configured = this.configText('rootFolderId').trim()
    this.rootPathHandle = configured || this.accountRoot
    if (configured && !this.rawByHandle.has(configured)) {
      throw DriverError.notFound('The configured rootFolderId does not exist in this MEGA account')
    }
    this.nodesLoadedAt = Date.now()
  }

  private keyForNode(raw: MegaRawNode): Uint8Array | null {
    if (this.keyCache.has(raw.h)) return this.keyCache.get(raw.h) ?? null
    let key: Uint8Array | null = null
    try {
      let parentKey: Uint8Array
      if (raw.h === this.accountRoot) {
        parentKey = this.masterKey
      } else if (raw.p && this.rawByHandle.has(raw.p)) {
        const parent = this.keyForNode(this.rawByHandle.get(raw.p)!)
        if (!parent || parent.length < 16) {
          this.keyCache.set(raw.h, null)
          return null
        }
        parentKey = parent.subarray(0, 16)
      } else {
        this.keyCache.set(raw.h, null)
        return null
      }

      const encoded = this.pickNodeKey(raw)
      if (!encoded) {
        this.keyCache.set(raw.h, null)
        return null
      }
      if (encoded.length > 32) {
        // Shares wrap node keys with the account RSA key.
        if (!this.rsa) throw DriverError.auth('MEGA share key requires the account RSA key')
        key = rsaDecrypt(encoded, this.rsa).subarray(0, raw.t === NODE_TYPE_FILE ? 32 : 16)
      } else {
        key = aesEcbDecrypt(parentKey, encoded).subarray(0, raw.t === NODE_TYPE_FILE ? 32 : 16)
      }
    } catch {
      key = null
    }
    this.keyCache.set(raw.h, key)
    return key
  }

  private pickNodeKey(raw: MegaRawNode): Uint8Array | null {
    if (typeof raw.k !== 'string' || !raw.k) return null
    const parts = raw.k.split('/')
    let chosen = parts[0]!
    for (const part of parts) {
      const separator = part.indexOf(':')
      if (separator < 0) continue
      const id = part.slice(0, separator)
      if (id === raw.h || id === this.userHandle) {
        chosen = part
        break
      }
    }
    const value = chosen.slice(chosen.indexOf(':') + 1)
    return value ? base64UrlDecode(value) : base64UrlDecode(chosen)
  }

  private attributeKey(type: number, key: Uint8Array): Uint8Array {
    if (type === NODE_TYPE_FILE && key.length >= 32) return unmergeKeyMac(key).subarray(0, 16)
    return key.subarray(0, 16)
  }

  private walkNode(handle: string, visited = new Set<string>()): void {
    if (visited.has(handle)) return
    visited.add(handle)
    const raw = this.rawByHandle.get(handle)
    if (!raw) return

    const key = this.keyForNode(raw)
    if (raw.h === this.accountRoot && raw.a && (!key || key.length < 16)) {
      throw DriverError.upstream('MEGA could not unlock the account root key; the password may be wrong')
    }
    let name = raw.h
    let attributes: Record<string, unknown> = {}
    if (raw.a) {
      try {
        const plain = aesCbcDecrypt(this.attributeKey(raw.t, key ?? new Uint8Array(16)), base64UrlDecode(raw.a))
        const parsed = unpackAttributes(plain)
        if (parsed) {
          attributes = parsed
          if (typeof parsed.n === 'string') name = parsed.n
        }
      } catch {
        // An attribute block we cannot open stays visible under its handle instead of hiding the
        // node entirely; reads of such a node fail explicitly below.
      }
    }

    const node: MegaNode = {
      handle: raw.h,
      parent: raw.p,
      name,
      size: Number(raw.s) || 0,
      modifiedAt: (Number(raw.ts) || 0) * 1000,
      folder: raw.t !== NODE_TYPE_FILE,
      type: raw.t,
      key,
      attributes,
    }
    this.nodeCache.set(handle, node)
    this.childrenCache.set(handle, this.childrenCache.get(handle) ?? [])
    if (raw.p) {
      const siblings = this.childrenCache.get(raw.p) ?? []
      siblings.push(node)
      this.childrenCache.set(raw.p, siblings)
    }
    if (node.folder) {
      for (const candidate of this.rawChildren.get(handle) ?? []) this.walkNode(candidate.h, visited)
    }
  }

  private rootNode(): MegaNode {
    const node = this.nodeCache.get(this.rootPathHandle)
    if (!node) throw DriverError.notFound('The MEGA root folder is not available')
    return node
  }

  private resolveNode(path: string): MegaNode {
    const clean = driverPath(path)
    if (clean === '/') return this.rootNode()
    const segments = clean.split('/').filter(Boolean)
    let current = this.rootNode()
    for (const segment of segments) {
      if (!current.folder) throw DriverError.notFound(`Not a folder: ${segment}`)
      const children = this.childrenCache.get(current.handle) ?? []
      const match = children.find((child) => child.name === segment)
      if (!match) throw DriverError.notFound(`MEGA node not found: ${segment}`)
      current = match
    }
    return current
  }

  private ensureFile(node: MegaNode): Uint8Array {
    if (node.folder) throw DriverError.unsupported('A MEGA folder cannot be read as a file')
    if (!node.key || node.key.length < 24) throw DriverError.upstream(`MEGA node ${node.handle} has no usable file key`)
    return node.key
  }

  private entryFor(node: MegaNode): DriverEntry {
    return {
      name: node.name,
      kind: node.folder ? 'folder' : 'file',
      size: node.folder ? 0 : node.size,
      modifiedAt: node.modifiedAt || 0,
      ref: node.handle,
      mime: node.folder ? 'application/octet-stream' : driverEntryMime(node.name),
    }
  }

  async list(path: string, options: DriverListOptions = {}): Promise<DriverListResult> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.loadNodes()
      const node = this.resolveNode(clean)
      if (!node.folder) throw DriverError.notFound('The path is a file, not a folder')
      let children = [...(this.childrenCache.get(node.handle) ?? [])]
      const search = options.search?.trim().toLowerCase()
      if (search) children = children.filter((child) => child.name.toLowerCase().includes(search))
      children.sort((left, right) => left.name.localeCompare(right.name))

      const pageSize = Math.max(1, options.pageSize ?? children.length ?? 1)
      if (options.page !== undefined) {
        const page = Math.max(1, options.page)
        const start = (page - 1) * pageSize
        const slice = children.slice(start, start + pageSize)
        const cursor = start + pageSize < children.length ? String(page + 1) : null
        return { entries: slice.map((child) => this.entryFor(child)), cursor, truncated: cursor !== null }
      }

      const limited = children.slice(0, 5_000)
      return {
        entries: limited.map((child) => this.entryFor(child)),
        cursor: null,
        truncated: children.length > limited.length,
      }
    })
  }

  async stat(path: string): Promise<DriverEntry> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.loadNodes()
      if (clean === '/') {
        const root = this.rootNode()
        return { name: root.name || 'root', kind: 'folder', size: 0, modifiedAt: root.modifiedAt, ref: root.handle }
      }
      return this.entryFor(this.resolveNode(clean))
    })
  }

  async read(path: string, _range?: string | null): Promise<Response> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.loadNodes()
      const node = this.resolveNode(clean)
      const stored = this.ensureFile(node)
      const download = await this.apiRaw<MegaGResponse>({ a: 'g', g: 1, n: node.handle, ssl: 2 })
      if (typeof download.g !== 'string' || !download.g) {
        throw DriverError.upstream('MEGA did not return a download address (the quota or bandwidth limit may be exhausted)')
      }
      const size = node.size || Number(download.s) || 0
      const mime = driverEntryMime(node.name)
      if (size === 0) return new Response(new Uint8Array(0), { headers: { 'content-type': mime } })

      const unmasked = stored.length >= 32 ? unmergeKeyMac(stored) : stored
      const aesKey = unmasked.subarray(0, 16)
      const nonce = stored.length >= 24 ? stored.subarray(16, 24) : new Uint8Array(8)

      let response: Response
      try {
        response = await this.request(`${download.g}/0-${size - 1}`, {
          retries: 0,
          redirect: 'follow',
          timeoutMs: 60_000,
        })
      } catch (error) {
        if (error instanceof DriverError && error.message.includes('509')) {
          throw DriverError.rateLimited('MEGA download bandwidth limit reached')
        }
        throw error
      }
      if (!response.body) throw DriverError.upstream('MEGA returned an empty download body')

      const body = response.body
      const reader = body.getReader()
      const decryptor = new MegaCtrDecryptor(aesKey, nonce)
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) {
                const tail = decryptor.finish()
                if (tail.length > 0) controller.enqueue(tail)
                controller.close()
                return
              }
              const plain = decryptor.process(new Uint8Array(value))
              if (plain.length > 0) {
                controller.enqueue(plain)
                return
              }
            }
          } catch {
            controller.error(DriverError.upstream('MEGA download stream was interrupted'))
          }
        },
        cancel() {
          return reader.cancel()
        },
      })
      return new Response(stream, {
        headers: { 'content-type': mime, 'content-length': String(size) },
      })
    })
  }

  async upload(path: string, body: Uint8Array | ReadableStream, options: DriverUploadOptions): Promise<void> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.loadNodes()
      if (clean === '/') throw DriverError.invalid('The root folder is not a file path')
      const bytes = await asBytes(body)
      if (bytes.byteLength !== options.size) throw DriverError.invalid('The upload body does not match the declared size')
      const parent = this.resolveNode(driverParentPath(clean))
      if (!parent.folder || !parent.key) throw DriverError.notFound('The MEGA destination folder does not exist')
      const name = driverFileName(clean)
      if (!name) throw DriverError.invalid('The upload path has no file name')

      const fileKey = crypto.getRandomValues(new Uint8Array(16))
      const nonce = crypto.getRandomValues(new Uint8Array(8))
      const mac = new MegaMac(fileKey, nonce)
      mac.update(bytes)
      const macBytes = mac.condense()
      const storedKey = mergeKeyMac(concat(fileKey, nonce), macBytes)

      const ciphertext = new Uint8Array(bytes.length)
      for (let offset = 0; offset < bytes.length; offset += ENCRYPT_CHUNK) {
        const end = Math.min(offset + ENCRYPT_CHUNK, bytes.length)
        const cipher = ctr(fileKey, counterBlock(nonce, offset / 16))
        const encrypted = cipher.encrypt(bytes.subarray(offset, end))
        ciphertext.set(encrypted, offset)
        options.onProgress?.(end, bytes.length)
      }

      const slot = await this.apiRaw<MegaUploadSlot>({ a: 'u', ssl: 2, s: bytes.length, ms: 0, r: 0, e: 0, v: 2 })
      if (typeof slot.p !== 'string' || !slot.p) throw DriverError.upstream('MEGA did not return an upload target')
      const uploaded = await this.request(`${slot.p}/0`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: ciphertext,
        redirect: 'follow',
        timeoutMs: 120_000,
      })
      const handle = parseUploadHandle(await uploaded.text())

      const attributes = packAttributes({ n: name })
      const encryptedAttributes = aesCbcEncrypt(fileKey, attributes)
      const encryptedKey = aesEcbEncrypt(parent.key.subarray(0, 16), storedKey)
      await this.apiRaw({
        a: 'p',
        t: parent.handle,
        n: [{ h: handle, t: NODE_TYPE_FILE, a: base64UrlEncode(encryptedAttributes), k: base64UrlEncode(encryptedKey) }],
      })
      await this.loadNodes(true)
    })
  }

  async mkdir(path: string): Promise<void> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.loadNodes()
      if (clean === '/') return
      const parent = this.resolveNode(driverParentPath(clean))
      if (!parent.folder || !parent.key) throw DriverError.notFound('The MEGA destination folder does not exist')
      const name = driverFileName(clean)
      if (!name) throw DriverError.invalid('The folder path has no name')
      const folderKey = crypto.getRandomValues(new Uint8Array(16))
      const attributes = aesCbcEncrypt(folderKey, packAttributes({ n: name }))
      const encryptedKey = aesEcbEncrypt(parent.key.subarray(0, 16), folderKey)
      await this.apiRaw({
        a: 'p',
        t: parent.handle,
        n: [{ h: 'xxxxxxxx', t: NODE_TYPE_FOLDER, a: base64UrlEncode(attributes), k: base64UrlEncode(encryptedKey) }],
      })
      await this.loadNodes(true)
    })
  }

  async rename(path: string, newName: string): Promise<void> {
    const clean = driverPath(path)
    return await this.run(async () => {
      const name = newName.trim()
      if (!name || name.includes('/')) throw DriverError.invalid('The new MEGA name is invalid')
      await this.loadNodes()
      const node = this.resolveNode(clean)
      if (!node.key) throw DriverError.upstream('The MEGA node key is not available')
      const attributes = aesCbcEncrypt(this.attributeKey(node.type, node.key), packAttributes({ ...node.attributes, n: name }))
      await this.apiRaw({ a: 'a', n: node.handle, at: base64UrlEncode(attributes) })
      await this.loadNodes(true)
    })
  }

  async move(fromPath: string, toPath: string): Promise<void> {
    const source = driverPath(fromPath)
    const target = driverPath(toPath)
    return await this.run(async () => {
      await this.loadNodes()
      const node = this.resolveNode(source)
      const targetName = driverFileName(target)
      if (!targetName) throw DriverError.invalid('The MEGA move target has no name')
      if (targetName !== node.name) await this.rename(source, targetName)
      await this.loadNodes()
      const parent = this.resolveNode(driverParentPath(target))
      if (!parent.folder) throw DriverError.notFound('The MEGA move destination is not a folder')
      await this.apiRaw({ a: 'm', n: node.handle, t: parent.handle })
      await this.loadNodes(true)
    })
  }

  async remove(path: string): Promise<void> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.loadNodes()
      const node = this.resolveNode(clean)
      if (node.handle === this.accountRoot || node.type === NODE_TYPE_TRASH) {
        throw DriverError.invalid('The MEGA root or rubbish bin cannot be removed')
      }
      if (this.moveToTrash()) {
        const trash = this.rawNodes.find((raw) => raw.t === NODE_TYPE_TRASH)
        if (trash) {
          await this.apiRaw({ a: 'm', n: node.handle, t: trash.h })
          await this.loadNodes(true)
          return
        }
      }
      await this.apiRaw({ a: 'd', n: node.handle })
      await this.loadNodes(true)
    })
  }

  private moveToTrash(): boolean {
    const value = this.ctx.config.moveToTrash
    return value === undefined ? true : Boolean(value)
  }

  async directLink(path: string): Promise<string | null> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.loadNodes()
      const node = this.resolveNode(clean)
      if (node.folder) return null
      const stored = this.ensureFile(node)
      let publicHandle = this.phByHandle.get(node.handle) ?? ''
      if (!publicHandle) {
        const exported = await this.apiRaw<{ ph?: string }>({ a: 'l', n: node.handle })
        if (typeof exported.ph === 'string') publicHandle = exported.ph
      }
      if (!publicHandle) throw DriverError.upstream('MEGA did not return a public link handle for this file')
      return `https://mega.nz/file/${publicHandle}#${base64UrlEncode(stored)}`
    })
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      const user = await this.run(async () => await this.apiRaw<MegaSessionUser>({ a: 'ug' }))
      return { ok: true, message: `MEGA is reachable${user.name ? ` · ${user.name}` : ''}` }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'MEGA is unavailable' }
    }
  }
}

export function createMegaDriver(ctx: DriverContext): MountDriver {
  return new MegaDriver(ctx)
}
