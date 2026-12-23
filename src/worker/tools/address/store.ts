import { AddressRecordStore } from './record-store'
import { AddressHistoryStore } from './history-store'
import { AddressSettingsStore } from './settings-store'

export class AddressStore {
  private readonly records: AddressRecordStore
  private readonly history: AddressHistoryStore
  private readonly settings: AddressSettingsStore

  constructor(db: D1Database, userId: string) {
    this.records = new AddressRecordStore(db, userId)
    this.history = new AddressHistoryStore(db, userId)
    this.settings = new AddressSettingsStore(db, userId)
  }

  listRecords(...args: Parameters<AddressRecordStore['listRecords']>) {
    return this.records.listRecords(...args)
  }

  getRecord(...args: Parameters<AddressRecordStore['getRecord']>) {
    return this.records.getRecord(...args)
  }

  createRecord(...args: Parameters<AddressRecordStore['createRecord']>) {
    return this.records.createRecord(...args)
  }

  updateRecord(...args: Parameters<AddressRecordStore['updateRecord']>) {
    return this.records.updateRecord(...args)
  }

  touchRecord(...args: Parameters<AddressRecordStore['touchRecord']>) {
    return this.records.touchRecord(...args)
  }

  batchUpdateRecords(...args: Parameters<AddressRecordStore['batchUpdateRecords']>) {
    return this.records.batchUpdateRecords(...args)
  }

  importRecords(...args: Parameters<AddressRecordStore['importRecords']>) {
    return this.records.importRecords(...args)
  }

  deleteRecord(...args: Parameters<AddressRecordStore['deleteRecord']>) {
    return this.records.deleteRecord(...args)
  }

  deleteAllRecords(...args: Parameters<AddressRecordStore['deleteAllRecords']>) {
    return this.records.deleteAllRecords(...args)
  }

  deleteRecords(...args: Parameters<AddressRecordStore['deleteRecords']>) {
    return this.records.deleteRecords(...args)
  }

  listRecordFacets(...args: Parameters<AddressRecordStore['listRecordFacets']>) {
    return this.records.listRecordFacets(...args)
  }

  listHistory(...args: Parameters<AddressHistoryStore['listHistory']>) {
    return this.history.listHistory(...args)
  }

  appendHistory(...args: Parameters<AddressHistoryStore['appendHistory']>) {
    return this.history.appendHistory(...args)
  }

  clearHistory(...args: Parameters<AddressHistoryStore['clearHistory']>) {
    return this.history.clearHistory(...args)
  }

  deleteHistory(...args: Parameters<AddressHistoryStore['deleteHistory']>) {
    return this.history.deleteHistory(...args)
  }

  getSettings(...args: Parameters<AddressSettingsStore['getSettings']>) {
    return this.settings.getSettings(...args)
  }

  saveSettings(...args: Parameters<AddressSettingsStore['saveSettings']>) {
    return this.settings.saveSettings(...args)
  }
}
