/**
 * Proton Drive account driver.
 *
 * Ported from `OpenList-Worker/src/backend/drivers/proton_drive`, but without the `openpgp`
 * dependency: Proton's trust chain is implemented with WebCrypto and the pure-JS primitives that
 * this application already ships (`@noble/ciphers`, `@noble/hashes`, `bcryptjs`).
 *
 * Trust chain:
 *   user private key  <- bcrypt(password, KeySalt) passphrase
 *     -> address private keys (Token is an OpenPGP message encrypted to the user keys)
 *       -> share private key (Passphrase is an OpenPGP message encrypted to the address keys)
 *         -> root node key (NodePassphrase encrypted to the share keys)
 *           -> child node keys (NodePassphrase encrypted to the parent node keys)
 *             -> file name / ContentKeyPacket / block payloads
 *
 * Supported: SRP-6a sign-in, 2FA, reusable credential + refresh-token rotation, listing, stat,
 * decrypted downloads, trashing, and the reference implementation's OpenPGP-encrypted mkdir/rename.
 * Move, copy and upload stay unsupported because the reference driver does not implement them.
 */
import { findCloudDriveDriver } from '@shared/clouddrive/drivers'
import { DriverError, driverEntryMime, type DriverContext, type DriverEntry, type DriverListOptions, type DriverListResult, type DriverUploadOptions, type MountDriver } from './contract'
import { HttpDriverBase, driverChildPath, driverFileName, driverParentPath, driverPath } from './http'
import { ACCOUNT_API, APP_VERSION, DRIVE_API, JSON_MIME, LINK_TYPE_FILE, LINK_TYPE_FOLDER, LIST_PAGE_SIZE, MAX_LIST_PAGES, SDK_VERSION, SHARE_TYPE_MAIN, USER_AGENT, base64Decode, base64Encode, computeSrpProof, dearmor, decryptAeadPacket, decryptArmoredMessage, decryptName, decryptPkesk, decryptSeipd, deriveSaltedKeyPass, encryptProtonText, extractLiteral, loadOpenpgp, parsePackets, parseXattrSize, protonNameHash, randomProtonPassphrase, totpCode, unlockArmoredKey, utf8, utf8Decoder } from './proton-drive-crypto'
import type { ParsedPrivateKey, ProtonAddress, ProtonBlock, ProtonLink, ProtonReusable, ProtonRevision, ProtonSalt, ProtonSessionKey, ProtonShare, ProtonUser } from './proton-drive-crypto'
// ---------- driver ----------

class ProtonDriveDriver extends HttpDriverBase implements MountDriver {
  readonly definition = findCloudDriveDriver('proton_drive')!
  readonly capabilities = this.definition.capabilities

  private accessToken = ''
  private refreshToken = ''
  private uid = ''
  private saltedKeyPass = ''
  private userKeys: ParsedPrivateKey[] = []
  private readonly addressKeyrings = new Map<string, ParsedPrivateKey[]>()
  private defaultAddressId = ''
  private share: ProtonShare | null = null
  private shareKeys: ParsedPrivateKey[] = []
  private rootLinkId = ''
  private keysReady = false

  private readonly linkCache = new Map<string, ProtonLink>()
  private readonly linkKeyCache = new Map<string, ParsedPrivateKey[]>()
  private readonly childrenCache = new Map<string, ProtonLink[]>()
  private readonly pathIdCache = new Map<string, string>()

  private credential(key: string): string {
    return this.ctx.credentials[key] ?? ''
  }

  private authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: JSON_MIME,
      'Content-Type': 'application/json',
      'X-Pm-Appversion': APP_VERSION,
      'X-Pm-Drive-Sdk-Version': SDK_VERSION,
      'User-Agent': USER_AGENT,
    }
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`
      if (this.uid) headers['X-Pm-Uid'] = this.uid
    }
    return headers
  }

  private async api<T>(
    path: string,
    options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown; auth?: boolean; params?: Record<string, string | number> } = {},
  ): Promise<T> {
    let url = path.startsWith('http') ? path : `${DRIVE_API}${path}`
    if (options.params) {
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(options.params)) query.set(key, String(value))
      url += `${url.includes('?') ? '&' : '?'}${query.toString()}`
    }
    const response = await this.json<T>(url, {
      method: options.method ?? 'GET',
      headers: this.authHeaders(),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    return response
  }

  private async account<T>(path: string, body: unknown): Promise<T> {
    try {
      return await this.json<T>(`${ACCOUNT_API}${path}`, {
        method: 'POST',
        headers: {
          Accept: JSON_MIME,
          'Content-Type': 'application/json',
          'X-Pm-Appversion': APP_VERSION,
          'X-Pm-Drive-Sdk-Version': SDK_VERSION,
          'User-Agent': USER_AGENT,
        },
        body: JSON.stringify(body),
      })
    } catch (error) {
      // Proton answers bad credentials with a 4xx status other than 401, which the HTTP base
      // class reports as `upstream`; for the auth endpoints that means "authorize again".
      if (error instanceof DriverError && error.kind === 'upstream' && /HTTP 4\d\d/.test(error.message)) {
        throw DriverError.auth(`Proton Drive sign-in was refused: ${error.message}`)
      }
      throw error
    }
  }

  private reusable(): ProtonReusable | null {
    const raw = this.credential('reusableCredential').trim()
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw.includes('{') ? raw : utf8Decoder.decode(base64Decode(raw))) as ProtonReusable
      if (!parsed || typeof parsed !== 'object') return null
      return parsed
    } catch {
      return null
    }
  }

  private async persistReusable(): Promise<void> {
    if (!this.accessToken || !this.refreshToken || !this.uid || !this.saltedKeyPass) return
    const payload: ProtonReusable = {
      UID: this.uid,
      AccessToken: this.accessToken,
      RefreshToken: this.refreshToken,
      SaltedKeyPass: base64Encode(utf8.encode(this.saltedKeyPass)),
    }
    await this.saveCredential({ reusableCredential: base64Encode(utf8.encode(JSON.stringify(payload))) })
  }

  private async refreshSession(): Promise<boolean> {
    if (!this.refreshToken) return false
    const result = await this.account<{ AccessToken?: string; RefreshToken?: string; UID?: string; Code?: number }>(
      '/auth/v4/refresh',
      { RefreshToken: this.refreshToken, ResponseType: 'token', GrantType: 'refresh_token', RedirectURI: 'https://drive.proton.me' },
    )
    if (!result.AccessToken) return false
    this.accessToken = result.AccessToken
    this.refreshToken = result.RefreshToken || this.refreshToken
    this.uid = result.UID || this.uid
    await this.persistReusable()
    return true
  }

  private async passwordLogin(): Promise<void> {
    const email = this.configText('email').trim()
    const password = this.credential('password')
    if (!email) throw DriverError.auth('Proton Drive needs the email config field')
    if (!password) throw DriverError.auth('Proton Drive needs the password credential or a reusableCredential')
    const info = await this.account<{
      Modulus: string
      ServerEphemeral: string
      Salt: string
      Version?: number
      SRPSession: string
    }>('/auth/info', { Username: email })
    if (!info.Modulus || !info.ServerEphemeral || !info.SRPSession) {
      throw DriverError.upstream('Proton Drive returned an invalid SRP challenge')
    }
    const proof = await computeSrpProof(email, password, info)
    let result = await this.account<{
      Code?: number
      AccessToken?: string
      RefreshToken?: string
      UID?: string
      TwoFactor?: { Enabled?: number }
    }>('/auth/v4', {
      Username: email,
      ClientEphemeral: proof.clientEphemeral,
      ClientProof: proof.clientProof,
      SRPSession: proof.srpSession,
    })
    if (result.Code === 1001 || result.TwoFactor?.Enabled) {
      const code = this.credential('twoFaCode').trim() || totpCode(this.credential('twoFaSecret').trim())
      if (!code) {
        throw DriverError.auth('Proton Drive requires a second factor: provide the twoFaCode credential (or twoFaSecret)')
      }
      result = await this.account<typeof result>('/auth/v4/2fa', { TwoFactorCode: code, SRPSession: proof.srpSession })
    }
    if (!result.AccessToken || !result.UID) {
      throw DriverError.auth('Proton Drive sign-in failed; check the email and password')
    }
    this.accessToken = result.AccessToken
    this.refreshToken = result.RefreshToken ?? ''
    this.uid = result.UID
  }

  protected async login(force: boolean): Promise<void> {
    if (!force && this.accessToken) return
    if (!force) {
      const reusable = this.reusable()
      if (reusable) {
        this.accessToken = reusable.AccessToken || ''
        this.refreshToken = reusable.RefreshToken || ''
        this.uid = reusable.UID || ''
        this.saltedKeyPass = reusable.SaltedKeyPass ? utf8Decoder.decode(base64Decode(reusable.SaltedKeyPass)) : ''
        if (this.accessToken) return
      }
    } else {
      const reusable = this.reusable()
      if (reusable) {
        this.refreshToken = reusable.RefreshToken || this.refreshToken
        this.uid = reusable.UID || this.uid
        if (!this.saltedKeyPass && reusable.SaltedKeyPass) this.saltedKeyPass = utf8Decoder.decode(base64Decode(reusable.SaltedKeyPass))
      }
    }
    if (this.refreshToken) {
      try {
        if (await this.refreshSession()) return
      } catch {
        // A revoked refresh token falls back to the password flow below.
      }
    }
    await this.passwordLogin()
    await this.persistReusable()
  }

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

  private async ensureKeys(): Promise<void> {
    if (this.keysReady && this.share) return
    const salts = await this.api<{ KeySalts?: ProtonSalt[] }>('/core/v4/keys/salts')
    const user = await this.api<{ User?: ProtonUser }>('/core/v4/users')
    const addresses = await this.api<{ Addresses?: ProtonAddress[] }>('/core/v4/addresses')
    if (!user.User || !Array.isArray(user.User.Keys)) throw DriverError.upstream('Proton Drive returned no user keys')

    if (!this.saltedKeyPass) {
      const primary = user.User.Keys.find((key) => key.Primary === 1) ?? user.User.Keys[0]
      const salt = (salts.KeySalts ?? []).find((entry) => entry.ID === primary?.ID)
      const password = this.credential('password')
      if (!salt || !password) {
        throw DriverError.auth('Proton Drive needs the password credential to unlock the account keys, or a reusableCredential carrying SaltedKeyPass')
      }
      this.saltedKeyPass = deriveSaltedKeyPass(password, salt.KeySalt)
      await this.persistReusable()
    }

    this.userKeys = []
    for (const key of user.User.Keys) {
      try {
        this.userKeys.push(...unlockArmoredKey(key.PrivateKey, this.saltedKeyPass))
      } catch {
        // Signing-only keys may not unlock; the encryption keys below still matter.
      }
    }
    if (this.userKeys.length === 0) {
      throw DriverError.auth('Proton Drive could not unlock the user keys; the password or reusable credential is wrong')
    }

    this.addressKeyrings.clear()
    const addressList = addresses.Addresses ?? []
    for (const address of addressList) {
      const ring: ParsedPrivateKey[] = []
      for (const key of address.Keys) {
        try {
          let passphrase = this.saltedKeyPass
          if (key.Token) {
            passphrase = utf8Decoder.decode(decryptArmoredMessage(key.Token, this.userKeys))
          }
          ring.push(...unlockArmoredKey(key.PrivateKey, passphrase))
        } catch {
          // Skip keys this client cannot open.
        }
      }
      if (ring.length > 0) this.addressKeyrings.set(address.ID, ring)
    }
    if (this.addressKeyrings.size === 0) throw DriverError.auth('Proton Drive could not unlock any address key')
    this.defaultAddressId = addressList[0]?.ID ?? ''

    const shares = await this.api<{ Shares?: ProtonShare[] }>('/drive/shares')
    const list = shares.Shares ?? []
    this.share = list.find((entry) => entry.Type === SHARE_TYPE_MAIN && entry.AddressID === this.defaultAddressId)
      ?? list.find((entry) => entry.Type === SHARE_TYPE_MAIN)
      ?? list[0]
      ?? null
    if (!this.share) throw DriverError.upstream('Proton Drive returned no main share')

    const addressRing = this.addressKeyrings.get(this.share.AddressID) ?? this.addressKeyrings.get(this.defaultAddressId)
    if (!addressRing) throw DriverError.auth('Proton Drive has no address key for the main share')
    try {
      const sharePassphrase = utf8Decoder.decode(decryptArmoredMessage(this.share.Passphrase, addressRing))
      const shareKey = unlockArmoredKey(this.share.Key, sharePassphrase)
      this.shareKeys = [...addressRing, ...shareKey]
    } catch {
      throw DriverError.upstream('Proton Drive could not unlock the main share keys')
    }

    const configured = this.configText('rootFolderId').trim()
    this.rootLinkId = configured || this.share.RootLinkID
    this.keysReady = true
    await this.linkKeyring(this.rootLinkId)
  }

  private async fetchLink(linkId: string): Promise<ProtonLink> {
    const cached = this.linkCache.get(linkId)
    if (cached) return cached
    if (!this.share) throw DriverError.upstream('Proton Drive share is not ready')
    const response = await this.api<{ Link?: ProtonLink }>(`/drive/volumes/${this.share.VolumeID}/links/${linkId}`)
    if (!response.Link) throw DriverError.notFound(`Proton link not found: ${linkId}`)
    this.linkCache.set(linkId, response.Link)
    return response.Link
  }

  private async linkKeyring(linkId: string): Promise<ParsedPrivateKey[]> {
    const cached = this.linkKeyCache.get(linkId)
    if (cached) return cached
    const link = await this.fetchLink(linkId)
    const parentRing = link.ParentLinkID ? await this.linkKeyring(link.ParentLinkID) : this.shareKeys
    let ring: ParsedPrivateKey[]
    try {
      const passphrase = utf8Decoder.decode(decryptArmoredMessage(link.NodePassphrase, parentRing))
      const nodeKeys = unlockArmoredKey(link.NodeKey, passphrase)
      ring = [...parentRing, ...nodeKeys]
    } catch {
      throw DriverError.upstream(`Proton Drive could not unlock the node keys of link ${linkId}`)
    }
    this.linkKeyCache.set(linkId, ring)
    return ring
  }

  private async decryptLinkName(link: ProtonLink, ring?: ParsedPrivateKey[]): Promise<string> {
    const keyring = ring ?? await this.linkKeyring(link.LinkID)
    try {
      return decryptName(link.Name, keyring)
    } catch {
      throw DriverError.upstream(`Proton Drive could not decrypt the name of link ${link.LinkID}`)
    }
  }

  private async listAllChildren(linkId: string): Promise<ProtonLink[]> {
    const cached = this.childrenCache.get(linkId)
    if (cached) return cached
    if (!this.share) throw DriverError.upstream('Proton Drive share is not ready')
    const all: ProtonLink[] = []
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const response = await this.api<{ Links?: ProtonLink[] }>(
        `/drive/volumes/${this.share.VolumeID}/links/${linkId}`,
        { params: { Children: 1, Page: page, PageSize: LIST_PAGE_SIZE, Thumbnail: 0 } },
      )
      const links = response.Links ?? []
      all.push(...links)
      if (links.length < LIST_PAGE_SIZE) break
    }
    this.childrenCache.set(linkId, all)
    return all
  }

  private async listPage(linkId: string, page: number, pageSize: number): Promise<ProtonLink[]> {
    if (!this.share) throw DriverError.upstream('Proton Drive share is not ready')
    const response = await this.api<{ Links?: ProtonLink[] }>(
      `/drive/volumes/${this.share.VolumeID}/links/${linkId}`,
      { params: { Children: 1, Page: Math.max(0, page - 1), PageSize: pageSize, Thumbnail: 0 } },
    )
    return response.Links ?? []
  }

  private async resolveLink(path: string): Promise<ProtonLink> {
    const clean = driverPath(path)
    if (clean === '/') return await this.fetchLink(this.rootLinkId)
    const cached = this.pathIdCache.get(clean)
    if (cached) {
      const link = await this.fetchLink(cached)
      if (link) return link
    }
    const segments = clean.split('/').filter(Boolean)
    let currentId = this.rootLinkId
    let currentPath = '/'
    for (const segment of segments) {
      const children = await this.listAllChildren(currentId)
      let found: ProtonLink | null = null
      for (const child of children) {
        const name = await this.decryptLinkName(child)
        if (name === segment) {
          found = child
          break
        }
      }
      if (!found) throw DriverError.notFound(`Proton Drive node not found: ${segment}`)
      currentId = found.LinkID
      currentPath = currentPath === '/' ? `/${segment}` : `${currentPath}/${segment}`
      this.pathIdCache.set(currentPath, currentId)
    }
    return await this.fetchLink(currentId)
  }

  private linkEntry(link: ProtonLink, name: string, size?: number): DriverEntry {
    const folder = link.Type === LINK_TYPE_FOLDER
    return {
      name,
      kind: folder ? 'folder' : 'file',
      size: folder ? 0 : Math.max(0, size ?? link.Size ?? 0),
      modifiedAt: (link.ModifyTime || link.CreateTime || 0) * 1000,
      ref: link.LinkID,
      mime: folder ? 'application/octet-stream' : driverEntryMime(name),
    }
  }

  private async decryptedSize(link: ProtonLink, ring: ParsedPrivateKey[]): Promise<number> {
    let size = 0
    if (link.XAttr) {
      try {
        const bytes = decryptArmoredMessage(link.XAttr, ring)
        size = parseXattrSize(bytes)
      } catch {
        size = 0
      }
    }
    return size || link.Size || 0
  }

  async list(path: string, options: DriverListOptions = {}): Promise<DriverListResult> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.ensureKeys()
      const folder = await this.resolveLink(clean)
      if (folder.Type !== LINK_TYPE_FOLDER) throw DriverError.notFound('The Proton Drive path is not a folder')
      const pageSize = Math.min(LIST_PAGE_SIZE, Math.max(1, options.pageSize ?? LIST_PAGE_SIZE))
      const page = options.page === undefined ? 1 : Math.max(1, options.page)
      const requested = options.page === undefined ? await this.listAllChildren(folder.LinkID) : await this.listPage(folder.LinkID, page, pageSize)
      const entries: DriverEntry[] = []
      const search = options.search?.trim().toLowerCase()
      for (const link of requested) {
        const name = await this.decryptLinkName(link)
        if (search && !name.toLowerCase().includes(search)) continue
        entries.push(this.linkEntry(link, name))
      }
      const cursor = options.page !== undefined && requested.length >= pageSize ? String(page + 1) : null
      return { entries, cursor, truncated: cursor !== null }
    })
  }

  async stat(path: string): Promise<DriverEntry> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.ensureKeys()
      if (clean === '/') {
        return { name: 'root', kind: 'folder', size: 0, modifiedAt: 0, ref: this.rootLinkId }
      }
      const link = await this.resolveLink(clean)
      const ring = await this.linkKeyring(link.LinkID)
      const name = await this.decryptLinkName(link, ring)
      const size = link.Type === LINK_TYPE_FILE ? await this.decryptedSize(link, ring) : 0
      return this.linkEntry(link, name, size)
    })
  }

  private async contentSessionKey(link: ProtonLink, ring: ParsedPrivateKey[]): Promise<ProtonSessionKey> {
    const packet = link.FileProperties?.ContentKeyPacket
    if (!packet) throw DriverError.upstream(`Proton Drive link ${link.LinkID} has no content key packet`)
    try {
      const packets = parsePackets(dearmor(packet))
      for (const entry of packets) {
        if (entry.tag !== 1) continue
        const session = decryptPkesk(entry.body, ring)
        if (session) return session
      }
    } catch {
      throw DriverError.upstream(`Proton Drive could not read the content key packet of link ${link.LinkID}`)
    }
    throw DriverError.upstream(`Proton Drive could not decrypt the content key of link ${link.LinkID}`)
  }

  private async revision(linkId: string): Promise<ProtonRevision> {
    if (!this.share) throw DriverError.upstream('Proton Drive share is not ready')
    const response = await this.api<{ Revisions?: ProtonRevision[] }>(
      `/drive/volumes/${this.share.VolumeID}/links/${linkId}/revisions`,
    )
    const revisions = response.Revisions ?? []
    const revision = revisions.find((entry) => entry.State === 1) ?? revisions[0]
    if (!revision || !revision.Blocks?.length) throw DriverError.upstream(`Proton Drive link ${linkId} has no blocks`)
    return revision
  }

  private async downloadBlock(block: ProtonBlock, session: ProtonSessionKey): Promise<Uint8Array> {
    const response = await this.request(block.BareURL, {
      headers: { Authorization: `Bearer ${block.Token}` },
      retries: 1,
      timeoutMs: 60_000,
      redirect: 'follow',
    })
    const encrypted = new Uint8Array(await response.arrayBuffer())
    const packets = parsePackets(encrypted)
    const dataPacket = packets.find((packet) => packet.tag === 18 || packet.tag === 20)
    if (!dataPacket) throw DriverError.upstream('Proton Drive returned a block without an OpenPGP data packet')
    let plain: Uint8Array | null
    try {
      plain = dataPacket.tag === 18
        ? decryptSeipd(dataPacket.body, session)
        : decryptAeadPacket(dataPacket.body, session)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Proton Drive could not decrypt a file block'
      if (/AEAD mode|SEIPD v2/i.test(message)) throw DriverError.unsupported(message)
      throw DriverError.upstream(message)
    }
    if (!plain) throw DriverError.upstream('Proton Drive could not decrypt a file block')
    const literal = extractLiteral(parsePackets(plain))
    if (!literal) throw DriverError.upstream('Proton Drive returned a block without literal data')
    return literal
  }

  async read(path: string, _range?: string | null): Promise<Response> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.ensureKeys()
      const link = await this.resolveLink(clean)
      if (link.Type !== LINK_TYPE_FILE) throw DriverError.unsupported('A Proton Drive folder cannot be read as a file')
      const ring = await this.linkKeyring(link.LinkID)
      const session = await this.contentSessionKey(link, ring)
      const revision = await this.revision(link.LinkID)
      const size = await this.decryptedSize(link, ring)
      const name = await this.decryptLinkName(link, ring)
      const mime = driverEntryMime(name)
      const blocks = (revision.Blocks ?? []).toSorted((left, right) => left.Index - right.Index)
      const driver = this
      let blockIndex = 0
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (blockIndex >= blocks.length) {
            controller.close()
            return
          }
          try {
            controller.enqueue(await driver.downloadBlock(blocks[blockIndex++]!, session))
          } catch (error) {
            controller.error(error)
          }
        },
      })
      const headers: Record<string, string> = { 'content-type': mime }
      if (size > 0) headers['content-length'] = String(size)
      return new Response(stream, { headers })
    })
  }

  async upload(path: string, _body: Uint8Array | ReadableStream, _options: DriverUploadOptions): Promise<void> {
    driverPath(path)
    throw DriverError.unsupported('Proton Drive uploads need the draft/revision block encryption protocol, which this driver does not implement')
  }

  async mkdir(path: string): Promise<void> {
    const clean = driverPath(path)
    if (clean === '/') throw DriverError.invalid('The root folder already exists')
    return await this.run(async () => {
      await this.ensureKeys()
      const parent = await this.resolveLink(driverParentPath(clean))
      const name = driverFileName(clean)
      const encryptedName = await encryptProtonText(name, parent.NodeKey)
      const nodePassphrase = randomProtonPassphrase()
      const encryptedPassphrase = await encryptProtonText(nodePassphrase, parent.NodeKey)
      const pgp = await loadOpenpgp()
      const { publicKey } = await pgp.generateKey({
        type: 'ecc',
        curve: 'curve25519Legacy',
        userIDs: [{ name, email: this.share?.Creator ?? '' }],
        format: 'armored',
      })
      if (!this.share) throw DriverError.upstream('Proton Drive share is not ready')
      await this.api(`/drive/shares/${this.share.ShareID}/folders`, {
        method: 'POST',
        body: {
          ParentLinkID: parent.LinkID,
          Name: encryptedName,
          Hash: protonNameHash(name),
          NodeKey: publicKey,
          NodePassphrase: encryptedPassphrase,
          NodePassphraseSignature: '',
          SignatureAddress: this.share.AddressID,
          NameSignatureEmail: this.share.Creator ?? '',
        },
      })
      this.cacheInvalidate(parent.LinkID)
    })
  }

  async rename(path: string, newName: string): Promise<void> {
    const clean = driverPath(path)
    driverPath(driverChildPath(driverParentPath(clean), newName))
    return await this.run(async () => {
      await this.ensureKeys()
      const link = await this.resolveLink(clean)
      const parent = await this.fetchLink(link.ParentLinkID ?? this.rootLinkId)
      if (!this.share) throw DriverError.upstream('Proton Drive share is not ready')
      const encryptedName = await encryptProtonText(newName, parent.NodeKey)
      await this.api(`/drive/volumes/${this.share.VolumeID}/links/${link.LinkID}/rename`, {
        method: 'PUT',
        body: {
          Name: encryptedName,
          NameSignatureEmail: this.share.Creator ?? '',
          Hash: protonNameHash(newName),
          OriginalHash: link.Hash ?? '',
        },
      })
      this.cacheInvalidate(link.LinkID)
    })
  }

  async move(fromPath: string, toPath: string): Promise<void> {
    driverPath(fromPath)
    driverPath(toPath)
    throw DriverError.unsupported('Proton Drive move needs cross-node passphrase re-encryption')
  }

  async remove(path: string): Promise<void> {
    const clean = driverPath(path)
    return await this.run(async () => {
      await this.ensureKeys()
      const link = await this.resolveLink(clean)
      if (link.LinkID === this.rootLinkId) throw DriverError.invalid('The Proton Drive root folder cannot be removed')
      if (!this.share) throw DriverError.upstream('Proton Drive share is not ready')
      await this.api(`/drive/volumes/${this.share.VolumeID}/links/${link.LinkID}/trash`, { method: 'POST' })
      this.cacheInvalidate(link.LinkID)
    })
  }

  private cacheInvalidate(linkId: string): void {
    this.linkCache.delete(linkId)
    this.linkKeyCache.delete(linkId)
    this.childrenCache.clear()
    this.pathIdCache.clear()
  }

  async directLink(_path: string): Promise<string | null> {
    // Proton Drive has no unauthenticated direct download URL; content always requires the
    // account session and client-side block decryption.
    return null
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      const user = await this.run(async () => {
        await this.ensureKeys()
        return await this.api<{ User?: ProtonUser }>('/core/v4/users')
      })
      return { ok: true, message: `Proton Drive is reachable${user.User?.Name ? ` · ${user.User.Name}` : ''}` }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Proton Drive is unavailable' }
    }
  }
}

export function createProtonDriveDriver(ctx: DriverContext): MountDriver {
  return new ProtonDriveDriver(ctx)
}
