
import { DriverError } from './contract'
import { driverChildPath, driverFileName, driverParentPath, driverPath } from './http'
import { sameName } from './yun139-driver-support'
import type { RawItem } from './yun139-driver-support'
import { Yun139DriverListing } from './yun139-driver-listing'
export abstract class Yun139DriverMutations extends Yun139DriverListing {

  // ---- Mutations -------------------------------------------------------------------------

  commonAccount(): { account: string; accountType: number } {
    return { account: this.account, accountType: 1 }
  }

  newJson(data: Record<string, unknown>): Record<string, unknown> {
    return {
      catalogType: 3,
      cloudID: this.cloudId(),
      cloudType: 1,
      commonAccountInfo: this.commonAccount(),
      ...data,
    }
  }

  async createFolder(parentId: string, name: string, path: string): Promise<void> {
    switch (this.type()) {
      case 'personal_new':
        await this.api('/file/create', {
          parentFileId: parentId,
          name,
          description: '',
          type: 'folder',
          fileRenameMode: 'force_rename',
        })
        return
      case 'personal':
        await this.api('/orchestration/personalCloud/catalog/v1.0/createCatalogExt', {
          createCatalogExtReq: {
            parentCatalogID: parentId,
            newCatalogName: name,
            commonAccountInfo: this.commonAccount(),
          },
        })
        return
      case 'family':
        await this.api('/orchestration/familyCloud-rebuild/cloudCatalog/v1.0/createCloudDoc', this.newJson({
          docLibName: name,
          path: driverParentPath(path),
        }))
        return
      case 'group':
        await this.api('/orchestration/group-rebuild/catalog/v1.0/createGroupCatalog', this.newJson({
          catalogName: name,
          parentFileId: parentId,
          path,
        }))
    }
  }

  async mkdir(path: string): Promise<void> {
    const clean = driverPath(path)
    if (clean === '/') return
    await this.run(async () => {
      const parentId = await this.resolveFolderId(driverParentPath(clean))
      await this.createFolder(parentId, driverFileName(clean), clean)
      this.pathIds.delete(clean)
    })
  }

  async renameItem(item: RawItem, path: string, newName: string): Promise<void> {
    if (!newName || newName.includes('/') || newName.includes('\\')) throw DriverError.invalid('The new name is invalid')
    switch (this.type()) {
      case 'personal_new':
        await this.api('/file/update', { fileId: item.ref, name: newName, description: '' })
        return
      case 'personal':
        if (item.folder) {
          await this.api('/orchestration/personalCloud/catalog/v1.0/updateCatalogInfo', {
            catalogID: item.ref, catalogName: newName, commonAccountInfo: this.commonAccount(),
          })
        } else {
          await this.api('/orchestration/personalCloud/content/v1.0/updateContentInfo', {
            contentID: item.ref, contentName: newName, commonAccountInfo: this.commonAccount(),
          })
        }
        return
      case 'group':
        if (item.folder) {
          await this.api('/orchestration/group-rebuild/catalog/v1.0/modifyGroupCatalog', this.newJson({
            groupID: this.cloudId(), modifyCatalogID: item.ref, modifyCatalogName: newName, path,
          }))
        } else {
          await this.api('/orchestration/group-rebuild/content/v1.0/modifyGroupContent', this.newJson({
            groupID: this.cloudId(), contentID: item.ref, contentName: newName, path,
          }))
        }
        return
      case 'family':
        if (item.folder) {
          await this.api('/modifyCloudDocV2', this.newJson({
            docLibName: newName, docLibraryID: item.ref, path,
          }))
        } else {
          await this.api('/orchestration/familyCloud-rebuild/photoContent/v1.0/modifyContentInfo', this.newJson({
            contentID: item.ref, contentName: newName, path,
          }))
        }
    }
  }

  async rename(path: string, newName: string): Promise<void> {
    const clean = driverPath(path)
    await this.run(async () => {
      const item = await this.resolveFile(clean)
      await this.renameItem(item, clean, newName)
      this.pathIds.clear()
    })
  }

  async batchOperation(item: RawItem, move: boolean, destinationId: string, destinationPath: string): Promise<void> {
    switch (this.type()) {
      case 'personal_new':
        await this.api(move ? '/file/batchMove' : '/file/batchCopy', {
          fileIds: [item.ref],
          toParentFileId: destinationId,
        })
        return
      case 'personal':
        await this.api('/orchestration/personalCloud/batchOprTask/v1.0/createBatchOprTask', {
          createBatchOprTaskReq: {
            taskType: 3,
            actionType: move ? '304' : 309,
            taskInfo: {
              contentInfoList: item.folder ? [] : [item.ref],
              catalogInfoList: item.folder ? [item.ref] : [],
              newCatalogID: destinationId,
            },
            commonAccountInfo: this.commonAccount(),
          },
        })
        return
      case 'group':
        await this.api('/orchestration/group-rebuild/task/v1.0/createBatchOprTask', this.newJson({
          taskType: 3,
          srcType: 2,
          srcGroupID: this.cloudId(),
          destType: 2,
          destGroupID: this.cloudId(),
          destPath: destinationPath,
          contentList: item.folder ? [] : [item.ref],
          catalogList: item.folder ? [item.ref] : [],
        }))
        return
      case 'family': {
        const payload = await this.api('https://group.yun.139.com/hcy/mutual/adapter/isbo/openApi/createBatchOprTask', {
          catalogList: item.folder ? [item.ref] : [],
          contentList: item.folder ? [] : [item.ref],
          accountInfo: { accountName: this.account, accountType: '1' },
          destCatalogID: destinationId,
          destGroupID: this.cloudId(),
          destPath: destinationPath,
          destType: 0,
          srcGroupID: this.cloudId(),
          srcType: 0,
          taskType: 3,
        })
        const result = payload.data?.result as { resultCode?: string; resultDesc?: string } | undefined
        if (result?.resultCode && result.resultCode !== '0') {
          throw DriverError.upstream(result.resultDesc || '139 family batch task failed')
        }
      }
    }
  }

  async renameCopiedItem(parentId: string, destinationPath: string, oldName: string, newName: string): Promise<void> {
    const items = await this.listFolderItems(parentId)
    const copied = items.find((item) => sameName(item.name, oldName))
    if (!copied) throw DriverError.upstream(`139 copied "${oldName}" but the copy cannot be found`)
    await this.renameItem(copied, driverChildPath(destinationPath, newName), newName)
  }

  async move(fromPath: string, toPath: string): Promise<void> {
    const from = driverPath(fromPath)
    const to = driverPath(toPath)
    await this.run(async () => {
      const item = await this.resolveFile(from)
      const targetName = driverFileName(to)
      const destinationId = await this.resolveFolderId(driverParentPath(to), true)
      if (item.name !== targetName) await this.renameItem(item, from, targetName)
      await this.batchOperation({ ...item, name: targetName }, true, destinationId, driverParentPath(to))
      this.pathIds.clear()
    })
  }

  async copy(fromPath: string, toPath: string): Promise<void> {
    const from = driverPath(fromPath)
    const to = driverPath(toPath)
    await this.run(async () => {
      const item = await this.resolveFile(from)
      const targetName = driverFileName(to)
      const destinationId = await this.resolveFolderId(driverParentPath(to), true)
      await this.batchOperation(item, false, destinationId, driverParentPath(to))
      if (item.name !== targetName) {
        await this.renameCopiedItem(destinationId, driverParentPath(to), item.name, targetName)
      }
      this.pathIds.clear()
    })
  }

  async remove(path: string): Promise<void> {
    const clean = driverPath(path)
    await this.run(async () => {
      const item = await this.resolveFile(clean)
      switch (this.type()) {
        case 'personal_new':
          await this.api('/recyclebin/batchTrash', { fileIds: [item.ref] })
          break
        case 'group':
          await this.api('/orchestration/group-rebuild/task/v1.0/createBatchOprTask', this.newJson({
            taskType: 2,
            srcGroupID: this.cloudId(),
            contentList: item.folder ? [] : [`${clean}/${item.ref}`],
            catalogList: item.folder ? [clean] : [],
          }))
          break
        case 'personal':
          await this.api('/orchestration/personalCloud/batchOprTask/v1.0/createBatchOprTask', {
            createBatchOprTaskReq: {
              taskType: 2,
              actionType: 201,
              taskInfo: {
                newCatalogID: '',
                contentInfoList: item.folder ? [] : [item.ref],
                catalogInfoList: item.folder ? [item.ref] : [],
              },
              commonAccountInfo: this.commonAccount(),
            },
          })
          break
        case 'family':
          await this.api('/orchestration/familyCloud-rebuild/batchOprTask/v1.0/createBatchOprTask', {
            catalogList: item.folder ? [item.ref] : [],
            contentList: item.folder ? [] : [item.ref],
            commonAccountInfo: this.commonAccount(),
            sourceCloudID: this.cloudId(),
            sourceCatalogType: 1002,
            taskType: 2,
            path: clean,
          })
      }
      this.pathIds.clear()
    })
  }
}
