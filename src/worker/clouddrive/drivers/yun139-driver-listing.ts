
import { DriverError, driverEntryMime, type DriverEntry, type DriverListOptions, type DriverListResult } from './contract'
import { driverFileName, driverParentPath, driverPath } from './http'
import { USER_AGENT, PAGE_LIMIT, MAX_PAGES, decodeTime, sizeOf, sameName } from './yun139-driver-support'
import type { PersonalItem, RawItem, ApiPayload } from './yun139-driver-support'
import { Yun139DriverLogin } from './yun139-driver-login'
export abstract class Yun139DriverListing extends Yun139DriverLogin {

  // ---- Listing ---------------------------------------------------------------------------

  async personalPage(parentId: string, cursor: string, pageSize: number): Promise<{ items: PersonalItem[]; next: string }> {
    const payload = await this.api('/file/list', {
      parentFileId: parentId || this.rootId() || '/',
      pageInfo: { pageCursor: cursor, pageSize },
      orderBy: 'updated_at',
      orderDirection: 'DESC',
      imageThumbnailStyleList: ['Small', 'Large'],
    }, (result) => this.detectWrongListing(parentId, result.data?.items))
    const data = payload.data as { items?: PersonalItem[]; nextPageCursor?: string } | undefined
    return {
      items: Array.isArray(data?.items) ? data.items : [],
      next: data?.nextPageCursor ?? '',
    }
  }

  /** The new personal cloud is cursor based; page N walks cursors N-1 times. */
  async personalPageNumber(parentId: string, page: number, pageSize: number): Promise<{ items: PersonalItem[]; next: string }> {
    let cursor = ''
    let current = 1
    for (;;) {
      const result = await this.personalPage(parentId, cursor, pageSize)
      if (current === page) return result
      if (!result.next || result.next === cursor) return { items: [], next: '' }
      cursor = result.next
      current += 1
      if (current > MAX_PAGES) return { items: [], next: '' }
    }
  }

  async personalAll(parentId: string, pageSize = PAGE_LIMIT): Promise<PersonalItem[]> {
    const items: PersonalItem[] = []
    let cursor = ''
    let page = 1
    for (;;) {
      const result = await this.personalPage(parentId, cursor, pageSize)
      items.push(...result.items)
      if (!result.next || result.next === cursor) return items
      cursor = result.next
      page += 1
      if (page > MAX_PAGES) return items
    }
  }

  async listFolderItems(folderId: string): Promise<RawItem[]> {
    switch (this.type()) {
      case 'personal_new': {
        const items = await this.personalAll(folderId)
        return items.map((item) => this.personalRaw(item))
      }
      case 'personal': {
        const payload = await this.api('/orchestration/personalCloud/catalog/v1.0/getDisk', {
          catalogID: folderId,
          sortDirection: 1,
          filterType: 0,
          catalogSortType: 0,
          contentSortType: 0,
          startNumber: 1,
          endNumber: 5000,
          commonAccountInfo: this.commonAccount(),
        })
        const result = payload.data?.getDiskResult as {
          nodeCount?: number
          catalogList?: Array<{ catalogID?: string; catalogName?: string; updateTime?: string }>
          fileList?: Array<{ contentID?: string; contentName?: string; contentSize?: number | string; updateTime?: string; createTime?: string }>
          contentList?: Array<{ contentID?: string; contentName?: string; contentSize?: number | string; updateTime?: string; createTime?: string }>
        } | undefined
        const files = result?.fileList ?? result?.contentList ?? []
        const folders = result?.catalogList ?? []
        return [
          ...folders.map((folder) => ({
            ref: folder.catalogID ?? '',
            name: folder.catalogName ?? '',
            size: 0,
            modified: decodeTime(folder.updateTime),
            folder: true,
          })),
          ...files.map((file) => ({
            ref: file.contentID ?? '',
            name: file.contentName ?? '',
            size: sizeOf(file.contentSize),
            modified: decodeTime(file.updateTime || file.createTime),
            folder: false,
          })),
        ].filter((item) => item.ref && item.name)
      }
      case 'family': {
        const collected: RawItem[] = []
        let page = 1
        for (;;) {
          const payload = await this.api('/orchestration/familyCloud-rebuild/content/v1.2/queryContentList',
            this.newJson({
              catalogID: folderId,
              contentSortType: 0,
              pageInfo: { pageNum: page, pageSize: PAGE_LIMIT },
              sortDirection: 1,
            }))
          const data = payload.data as {
            path?: string
            totalCount?: number
            cloudCatalogList?: Array<{ catalogID?: string; catalogName?: string; lastUpdateTime?: string; createTime?: string }>
            cloudContentList?: Array<{ contentID?: string; contentName?: string; contentSize?: number | string; lastUpdateTime?: string; createTime?: string }>
          } | undefined
          const folders = data?.cloudCatalogList ?? []
          const files = data?.cloudContentList ?? []
          collected.push(
            ...folders.map((folder) => ({
              ref: folder.catalogID ?? '', name: folder.catalogName ?? '', size: 0,
              modified: decodeTime(folder.lastUpdateTime || folder.createTime), folder: true,
            })),
            ...files.map((file) => ({
              ref: file.contentID ?? '', name: file.contentName ?? '', size: sizeOf(file.contentSize),
              modified: decodeTime(file.lastUpdateTime || file.createTime), folder: false,
            })),
          )
          if (folders.length + files.length === 0 || Number(data?.totalCount ?? 0) === 0) break
          if (folders.length + files.length < PAGE_LIMIT) break
          page += 1
          if (page > MAX_PAGES) break
        }
        return collected.filter((item) => item.ref && item.name)
      }
      case 'group': {
        const collected: RawItem[] = []
        let page = 1
        for (;;) {
          const start = (page - 1) * PAGE_LIMIT + 1
          const payload = await this.api('/orchestration/group-rebuild/content/v1.0/queryGroupContentList',
            this.newJson({
              groupID: this.cloudId(),
              catalogID: folderId,
              contentSortType: 0,
              sortDirection: 1,
              startNumber: start,
              endNumber: start + PAGE_LIMIT - 1,
              path: folderId,
            }))
          const result = payload.data?.getGroupContentResult as {
            nodeCount?: number
            catalogList?: Array<{ catalogID?: string; catalogName?: string; updateTime?: string; path?: string }>
            contentList?: Array<{ contentID?: string; contentName?: string; contentSize?: number | string; updateTime?: string }>
          } | undefined
          const folders = result?.catalogList ?? []
          const files = result?.contentList ?? []
          collected.push(
            ...folders.map((folder) => ({
              ref: folder.catalogID ?? '', name: folder.catalogName ?? '', size: 0,
              modified: decodeTime(folder.updateTime), folder: true,
            })),
            ...files.map((file) => ({
              ref: file.contentID ?? '', name: file.contentName ?? '', size: sizeOf(file.contentSize),
              modified: decodeTime(file.updateTime), folder: false,
            })),
          )
          if (folders.length + files.length === 0) break
          if (collected.length >= Number(result?.nodeCount ?? 0)) break
          page += 1
          if (page > MAX_PAGES) break
        }
        return collected.filter((item) => item.ref && item.name)
      }
    }
  }

  personalRaw(item: PersonalItem): RawItem {
    const ref = String(item.fileId ?? item.catalogId ?? item.catalogID ?? '')
    return {
      ref,
      name: item.name ?? '',
      size: sizeOf(item.size),
      modified: decodeTime(item.updatedAt || item.createdAt),
      folder: item.type === 'folder',
    }
  }

  entryOf(item: RawItem): DriverEntry {
    return {
      name: item.name,
      kind: item.folder ? 'folder' : 'file',
      size: item.folder ? 0 : item.size,
      modifiedAt: item.modified,
      ref: item.ref,
      mime: item.folder ? 'application/octet-stream' : driverEntryMime(item.name),
    }
  }

  async resolveFolderId(path: string, create = false): Promise<string> {
    const clean = driverPath(path)
    const root = this.rootId()
    if (clean === '/' || clean === `/${root}`) return root
    const segments = clean.split('/').filter(Boolean)
    let parent = root
    let prefix = ''
    for (const segment of segments) {
      prefix = `${prefix}/${segment}`
      const cached = this.pathIds.get(prefix)
      if (cached) {
        parent = cached
        continue
      }
      const items = await this.listFolderItems(parent)
      const found = items.find((item) => item.folder && sameName(item.name, segment))
      if (found) {
        parent = found.ref
        this.pathIds.set(prefix, parent)
        continue
      }
      if (!create) throw DriverError.notFound(`139 folder not found: ${segment}`)
      await this.createFolder(parent, segment, prefix)
      const again = await this.listFolderItems(parent)
      const created = again.find((item) => item.folder && sameName(item.name, segment))
      if (!created) throw DriverError.upstream(`139 could not create the folder: ${segment}`)
      parent = created.ref
      this.pathIds.set(prefix, parent)
    }
    return parent
  }

  async resolveFile(path: string): Promise<RawItem> {
    const clean = driverPath(path)
    if (clean === '/') throw DriverError.notFound('The root is not a file')
    const parentId = await this.resolveFolderId(driverParentPath(clean))
    const items = await this.listFolderItems(parentId)
    const name = driverFileName(clean)
    const found = items.find((item) => !item.folder && sameName(item.name, name))
    if (!found) throw DriverError.notFound(`139 file not found: ${name}`)
    return found
  }

  async list(path: string, options: DriverListOptions = {}): Promise<DriverListResult> {
    const clean = driverPath(path)
    return this.run(async () => {
      const folderId = await this.resolveFolderId(clean)
      const pageSize = Math.min(PAGE_LIMIT, Math.max(1, options.pageSize ?? PAGE_LIMIT))
      const search = options.search?.trim().toLocaleLowerCase() ?? ''
      let items: RawItem[]
      let cursor: string | null = null
      let truncated = false

      if (this.type() === 'personal_new') {
        if (options.page !== undefined) {
          const result = await this.personalPageNumber(folderId, Math.max(1, options.page), pageSize)
          items = result.items.map((item) => this.personalRaw(item))
          cursor = result.next || null
          truncated = cursor !== null
        } else {
          const raw: PersonalItem[] = []
          let cursor = ''
          let pages = 0
          for (;;) {
            const result = await this.personalPage(folderId, cursor, pageSize)
            raw.push(...result.items)
            pages += 1
            if (!result.next || result.next === cursor) break
            cursor = result.next
            if (pages >= MAX_PAGES) {
              truncated = true
              break
            }
          }
          items = raw.map((item) => this.personalRaw(item))
        }
      } else {
        items = await this.listFolderItems(folderId)
        if (options.page !== undefined) {
          const page = Math.max(1, options.page)
          items = items.slice((page - 1) * pageSize, page * pageSize)
          cursor = page * pageSize < items.length ? String(page + 1) : null
        }
      }

      if (search) items = items.filter((item) => item.name.toLocaleLowerCase().includes(search))
      const entries = items.map((item) => this.entryOf(item)).filter((entry) => entry.name)
      return { entries, cursor, truncated }
    })
  }

  async stat(path: string): Promise<DriverEntry> {
    const clean = driverPath(path)
    return this.run(async () => {
      if (clean === '/') {
        return { name: 'root', kind: 'folder', size: 0, modifiedAt: Date.now(), ref: this.rootId() }
      }
      const parentId = await this.resolveFolderId(driverParentPath(clean))
      const items = await this.listFolderItems(parentId)
      const name = driverFileName(clean)
      const found = items.find((item) => sameName(item.name, name))
      if (!found) throw DriverError.notFound(`139 item not found: ${name}`)
      return this.entryOf(found)
    })
  }

  // ---- Reading ---------------------------------------------------------------------------

  async downloadUrl(item: RawItem, path: string): Promise<string> {
    let payload: ApiPayload
    switch (this.type()) {
      case 'personal_new':
        payload = await this.api('/file/getDownloadUrl', { fileId: item.ref })
        break
      case 'family':
        payload = await this.api('/orchestration/familyCloud-rebuild/content/v1.0/getFileDownLoadURL',
          this.newJson({ contentID: item.ref, path }))
        break
      case 'group':
        payload = await this.api('/orchestration/group-rebuild/groupManage/v1.0/getGroupFileDownLoadURL',
          this.newJson({ contentID: item.ref, groupID: this.cloudId(), path }))
        break
      default:
        payload = await this.api('/orchestration/personalCloud/uploadAndDownload/v1.0/downloadRequest',
          { contentID: item.ref, commonAccountInfo: this.commonAccount() })
    }
    const data = payload.data as { cdnSwitch?: boolean; cdnUrl?: string; url?: string; downloadURL?: string } | undefined
    const url = (data?.cdnSwitch ? data?.cdnUrl : '') || data?.url || data?.cdnUrl || data?.downloadURL || ''
    if (!url) throw DriverError.upstream('139 returned no download address')
    return url
  }

  async read(path: string, range?: string | null): Promise<Response> {
    const clean = driverPath(path)
    return this.run(async () => {
      const item = await this.resolveFile(clean)
      if (item.folder) throw DriverError.unsupported('A folder cannot be read as a file')
      const url = await this.downloadUrl(item, clean)
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Referer: 'https://yun.139.com/',
          'User-Agent': USER_AGENT,
          ...(range ? { Range: range } : {}),
        },
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => undefined)
        throw this.responseError(response.status, '139 download failed')
      }
      return response
    })
  }

  async directLink(path: string): Promise<string | null> {
    const clean = driverPath(path)
    return this.run(async () => {
      const item = await this.resolveFile(clean)
      if (item.folder) return null
      return await this.downloadUrl(item, clean)
    })
  }

  responseError(status: number, prefix: string): DriverError {
    if (status === 401 || status === 403) return DriverError.auth(`${prefix} (HTTP ${status})`)
    if (status === 404) return DriverError.notFound(`${prefix} (HTTP 404)`)
    if (status === 429) return DriverError.rateLimited(`${prefix} (HTTP 429)`)
    return DriverError.upstream(`${prefix} (HTTP ${status})`)
  }
}
