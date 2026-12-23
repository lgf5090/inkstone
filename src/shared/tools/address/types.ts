/** Shared contracts for the address generator tool. */

export type AddressCountryCode =
  | 'us'
  | 'ca'
  | 'gb'
  | 'au'
  | 'de'
  | 'fr'
  | 'cn'
  | 'hk'
  | 'jp'
  | 'sg'
  | 'tr'
  | 'ru'
  | 'tw'
  | 'kr'
  | 'it'
  | 'es'
  | 'nl'
  | 'my'
  | 'th'
  | 'ph'
  | 'ar'
  | 'vn'
  | 'br'
  | 'in'
  | 'id'
  | 'mx'
  | 'za'
  | 'nz'
  | 'ie'
  | 'ch'
  | 'se'
  | 'no'

export type AddressDisplayMode = 'ui' | 'native'

export type AddressNavView = 'generator' | 'favorites' | 'history' | 'batch' | 'settings'

export type AddressFieldGroup =
  | 'basic'
  | 'address'
  | 'contact'
  | 'identity'
  | 'payment'
  | 'work'
  | 'online'
  | 'physical'
  | 'device'
  | 'education'

export type AddressFieldKey =
  | 'firstName'
  | 'lastName'
  | 'fullNameTransliterated'
  | 'gender'
  | 'birthday'
  | 'title'
  | 'hairColor'
  | 'street'
  | 'unit'
  | 'city'
  | 'district'
  | 'state'
  | 'stateCode'
  | 'stateFull'
  | 'zip'
  | 'country'
  | 'fullAddress'
  | 'addressAlias'
  | 'translatedAddress'
  | 'translatedAddressZh'
  | 'phone'
  | 'email'
  | 'fax'
  | 'tempEmail'
  | 'idLabel'
  | 'idNumber'
  | 'passportNumber'
  | 'cardBrand'
  | 'cardNumber'
  | 'cardExpiry'
  | 'cardCvv'
  | 'occupation'
  | 'companyName'
  | 'companySize'
  | 'employmentStatus'
  | 'monthlySalary'
  | 'username'
  | 'password'
  | 'personalHomepage'
  | 'securityQuestion'
  | 'securityAnswer'
  | 'height'
  | 'weight'
  | 'bloodType'
  | 'os'
  | 'guid'
  | 'userAgent'
  | 'educationLevel'

/** Every field is generated; the field selection only controls display and export. */
export interface GeneratedAddress {
  country: AddressCountryCode
  countryName: string
  regionCode: string
  regionName: string
  state: string
  stateCode: string
  stateFull: string
  city: string
  district: string
  street: string
  unit: string
  addressAlias: string
  zip: string
  fullAddress: string
  translatedAddress: string
  translatedAddressZh: string

  firstName: string
  lastName: string
  fullNameTransliterated: string
  gender: 'male' | 'female'
  birthday: string
  title: string
  hairColor: string

  phone: string
  email: string
  fax: string
  tempEmail: string

  idLabel: string
  idNumber: string
  passportNumber: string

  cardBrand: string
  cardNumber: string
  cardExpiry: string
  cardCvv: string

  occupation: string
  companyName: string
  companySize: string
  employmentStatus: string
  monthlySalary: string

  username: string
  password: string
  personalHomepage: string
  securityQuestion: string
  securityAnswer: string

  height: string
  weight: string
  bloodType: string

  os: string
  guid: string
  userAgent: string

  educationLevel: string

  seed: string
  generatedAt: number
}

export interface AddressRecord {
  id: string
  label: string
  note: string
  category: string
  tags: string[]
  isPinned: boolean
  country: AddressCountryCode
  regionCode: string
  displayMode: AddressDisplayMode
  data: GeneratedAddress
  createdAt: number
  updatedAt: number
  lastUsedAt: number
}

export interface AddressBackupRecord {
  label: string
  note: string
  category: string
  tags: string[]
  displayMode: AddressDisplayMode
  data: GeneratedAddress
  lastUsedAt?: number
}

export interface AddressBackup {
  version: 1
  exportedAt: number
  records: AddressBackupRecord[]
}

export interface AddressBatchUpdateResult {
  updated: number
  tagsSkipped: number
}

export interface AddressFacet {
  name: string
  count: number
}

export interface AddressRecordFacets {
  categories: AddressFacet[]
  tags: AddressFacet[]
}

export interface AddressHistoryEntry {
  id: string
  country: AddressCountryCode
  regionCode: string
  displayMode: AddressDisplayMode
  data: GeneratedAddress
  createdAt: number
}

export interface AddressHistoryInput {
  displayMode: AddressDisplayMode
  address: GeneratedAddress
}

export interface AddressShare {
  token: string
  recordId: string
  expiresAt: number
  revokedAt: number
  createdAt: number
}

/** A public share never carries identity, payment, password or device identifiers. */
export type AddressShareSnapshot = Omit<
  GeneratedAddress,
  | 'idLabel'
  | 'idNumber'
  | 'cardNumber'
  | 'cardCvv'
  | 'password'
  | 'securityAnswer'
  | 'guid'
  | 'userAgent'
>

export type AddressExportFormat = 'csv' | 'json' | 'txt' | 'sql' | 'vcf'

export interface AddressExportJob {
  id: string
  country: AddressCountryCode
  regionCode: string
  format: AddressExportFormat
  count: number
  fieldKeys: AddressFieldKey[]
  fileSize: number
  createdAt: number
  downloadUrl: string
}

export interface AddressSettings {
  defaultCountry: AddressCountryCode
  defaultRegion: string
  displayMode: AddressDisplayMode
  fieldKeys: AddressFieldKey[]
  autoSaveHistory: boolean
  historyRetentionDays: number
  shareExpiryDays: number
  defaultExportFormat: AddressExportFormat
  includeSensitiveInExport: boolean
  updatedAt: number
}

export interface AddressGenerationOptions {
  country: AddressCountryCode
  regionCode?: string | null
  districtCode?: string | null
  displayMode: AddressDisplayMode
  seed?: string
  locale: 'zh-CN' | 'en-US'
}

export interface AddressBatchOptions extends AddressGenerationOptions {
  count: number
  fieldKeys: AddressFieldKey[]
  format: AddressExportFormat
}

export interface AddressShareCreateResult {
  token: string
  url: string
  expiresAt: number
}
