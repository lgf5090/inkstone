import type {
  AddressCountryCode,
  AddressExportFormat,
  AddressFieldGroup,
  AddressFieldKey,
  AddressSettings,
} from './types'

export const ADDRESS_COUNTRY_CODES = [
  'us',
  'ca',
  'gb',
  'au',
  'de',
  'fr',
  'cn',
  'hk',
  'jp',
  'sg',
  'tr',
  'ru',
  'tw',
  'kr',
  'it',
  'es',
  'nl',
  'my',
  'th',
  'ph',
  'ar',
  'vn',
  'br',
  'in',
  'id',
  'mx',
  'za',
  'nz',
  'ie',
  'ch',
  'se',
  'no',
] as const satisfies readonly AddressCountryCode[]

export const ADDRESS_COUNTRY_GROUPS = [
  'americas',
  'europe',
  'asia-pacific',
  'middle-east',
  'africa',
] as const

export type AddressCountryGroup = (typeof ADDRESS_COUNTRY_GROUPS)[number]

export const ADDRESS_COUNTRY_GROUP_MAP: Readonly<Record<AddressCountryCode, AddressCountryGroup>> = {
  us: 'americas',
  ca: 'americas',
  ar: 'americas',
  gb: 'europe',
  de: 'europe',
  fr: 'europe',
  it: 'europe',
  es: 'europe',
  nl: 'europe',
  ru: 'europe',
  cn: 'asia-pacific',
  hk: 'asia-pacific',
  tw: 'asia-pacific',
  jp: 'asia-pacific',
  kr: 'asia-pacific',
  sg: 'asia-pacific',
  my: 'asia-pacific',
  th: 'asia-pacific',
  ph: 'asia-pacific',
  vn: 'asia-pacific',
  au: 'asia-pacific',
  tr: 'middle-east',
  br: 'americas',
  mx: 'americas',
  in: 'asia-pacific',
  id: 'asia-pacific',
  nz: 'asia-pacific',
  ie: 'europe',
  ch: 'europe',
  se: 'europe',
  no: 'europe',
  za: 'africa',
}

export const ADDRESS_DISPLAY_MODES = ['ui', 'native'] as const

export const ADDRESS_FIELD_GROUPS = [
  'basic',
  'address',
  'contact',
  'identity',
  'payment',
  'work',
  'online',
  'physical',
  'device',
  'education',
] as const satisfies readonly AddressFieldGroup[]

export const ADDRESS_EXPORT_FORMATS = [
  'csv',
  'json',
  'txt',
  'sql',
  'vcf',
] as const satisfies readonly AddressExportFormat[]

export const ADDRESS_LIMITS = {
  maxRecords: 500,
  maxHistory: 500,
  maxExports: 30,
  maxSharesPerRecord: 10,
  maxBatchCount: 500,
  maxExportBytes: 8 * 1024 * 1024,
  maxRecordBytes: 64 * 1024,
  maxHistoryItemsPerRequest: 20,
  maxSeedLength: 128,
  maxLabelLength: 80,
  maxNoteLength: 500,
  maxSearchLength: 100,
  maxTags: 12,
  maxTagLength: 24,
  maxCategoryLength: 40,
  maxBatchDelete: 100,
  maxImportRecords: 500,
  maxBackupBytes: 10 * 1024 * 1024,
  readBudgetPerMinute: 120,
  writeBudgetPerMinute: 60,
  exportBudgetPerMinute: 10,
} as const

export const ADDRESS_HISTORY_RETENTION_DAYS = [7, 30, 90, 365] as const
export const ADDRESS_SHARE_EXPIRY_DAYS = [1, 7, 30] as const

/** Values a public share must never expose, even when the owner selected every field. */
export const ADDRESS_SHARE_EXCLUDED_FIELDS = [
  'idLabel',
  'idNumber',
  'cardNumber',
  'cardCvv',
  'password',
  'securityAnswer',
  'guid',
  'userAgent',
] as const satisfies readonly AddressFieldKey[]

export const DEFAULT_ADDRESS_SETTINGS: AddressSettings = {
  defaultCountry: 'us',
  defaultRegion: '',
  displayMode: 'ui',
  fieldKeys: [],
  autoSaveHistory: true,
  historyRetentionDays: 30,
  shareExpiryDays: 7,
  defaultExportFormat: 'csv',
  includeSensitiveInExport: false,
  updatedAt: 0,
}
