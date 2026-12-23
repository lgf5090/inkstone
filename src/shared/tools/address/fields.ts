import type { MessageKey } from '@shared/locales/en-US'
import type { AddressFieldGroup, AddressFieldKey } from './types'

export interface AddressFieldDefinition {
  key: AddressFieldKey
  group: AddressFieldGroup
  labelKey: MessageKey
  sensitive?: boolean
  defaultVisible: boolean
  exportColumn: string
}

export const ADDRESS_FIELD_GROUP_LABELS: Readonly<Record<AddressFieldGroup, MessageKey>> = {
  basic: 'tools.address.groups.basic',
  address: 'tools.address.groups.address',
  contact: 'tools.address.groups.contact',
  identity: 'tools.address.groups.identity',
  payment: 'tools.address.groups.payment',
  work: 'tools.address.groups.work',
  online: 'tools.address.groups.online',
  physical: 'tools.address.groups.physical',
  device: 'tools.address.groups.device',
  education: 'tools.address.groups.education',
}

export const ADDRESS_FIELD_DEFINITIONS: readonly AddressFieldDefinition[] = [
  { key: 'firstName', group: 'basic', labelKey: 'tools.address.fields.first_name', defaultVisible: true, exportColumn: 'first_name' },
  { key: 'lastName', group: 'basic', labelKey: 'tools.address.fields.last_name', defaultVisible: true, exportColumn: 'last_name' },
  { key: 'fullNameTransliterated', group: 'basic', labelKey: 'tools.address.fields.full_name_transliterated', defaultVisible: true, exportColumn: 'full_name_transliterated' },
  { key: 'gender', group: 'basic', labelKey: 'tools.address.fields.gender', defaultVisible: true, exportColumn: 'gender' },
  { key: 'birthday', group: 'basic', labelKey: 'tools.address.fields.birthday', defaultVisible: true, exportColumn: 'birthday' },
  { key: 'title', group: 'basic', labelKey: 'tools.address.fields.title', defaultVisible: true, exportColumn: 'title' },
  { key: 'hairColor', group: 'basic', labelKey: 'tools.address.fields.hair_color', defaultVisible: true, exportColumn: 'hair_color' },

  { key: 'street', group: 'address', labelKey: 'tools.address.fields.street', defaultVisible: true, exportColumn: 'street' },
  { key: 'unit', group: 'address', labelKey: 'tools.address.fields.unit', defaultVisible: true, exportColumn: 'unit' },
  { key: 'city', group: 'address', labelKey: 'tools.address.fields.city', defaultVisible: true, exportColumn: 'city' },
  { key: 'district', group: 'address', labelKey: 'tools.address.fields.district', defaultVisible: true, exportColumn: 'district' },
  { key: 'state', group: 'address', labelKey: 'tools.address.fields.state', defaultVisible: true, exportColumn: 'state' },
  { key: 'stateCode', group: 'address', labelKey: 'tools.address.fields.state_code', defaultVisible: true, exportColumn: 'state_code' },
  { key: 'stateFull', group: 'address', labelKey: 'tools.address.fields.state_full', defaultVisible: true, exportColumn: 'state_full' },
  { key: 'zip', group: 'address', labelKey: 'tools.address.fields.zip', defaultVisible: true, exportColumn: 'postal_code' },
  { key: 'country', group: 'address', labelKey: 'tools.address.fields.country', defaultVisible: true, exportColumn: 'country' },
  { key: 'fullAddress', group: 'address', labelKey: 'tools.address.fields.full_address', defaultVisible: true, exportColumn: 'full_address' },
  { key: 'addressAlias', group: 'address', labelKey: 'tools.address.fields.address_alias', defaultVisible: true, exportColumn: 'address_alias' },
  { key: 'translatedAddress', group: 'address', labelKey: 'tools.address.fields.translated_address', defaultVisible: true, exportColumn: 'translated_address' },
  { key: 'translatedAddressZh', group: 'address', labelKey: 'tools.address.fields.translated_address_zh', defaultVisible: true, exportColumn: 'translated_address_zh' },

  { key: 'phone', group: 'contact', labelKey: 'tools.address.fields.phone', defaultVisible: true, exportColumn: 'phone' },
  { key: 'email', group: 'contact', labelKey: 'tools.address.fields.email', defaultVisible: true, exportColumn: 'email' },
  { key: 'fax', group: 'contact', labelKey: 'tools.address.fields.fax', defaultVisible: true, exportColumn: 'fax' },
  { key: 'tempEmail', group: 'contact', labelKey: 'tools.address.fields.temp_email', defaultVisible: true, exportColumn: 'temp_email' },

  { key: 'idLabel', group: 'identity', labelKey: 'tools.address.fields.id_label', defaultVisible: true, exportColumn: 'id_type' },
  { key: 'idNumber', group: 'identity', labelKey: 'tools.address.fields.id_number', sensitive: true, defaultVisible: true, exportColumn: 'id_number' },
  { key: 'passportNumber', group: 'identity', labelKey: 'tools.address.fields.passport_number', defaultVisible: true, exportColumn: 'passport_number' },

  { key: 'cardBrand', group: 'payment', labelKey: 'tools.address.fields.card_brand', defaultVisible: true, exportColumn: 'card_brand' },
  { key: 'cardNumber', group: 'payment', labelKey: 'tools.address.fields.card_number', sensitive: true, defaultVisible: true, exportColumn: 'card_number' },
  { key: 'cardExpiry', group: 'payment', labelKey: 'tools.address.fields.card_expiry', defaultVisible: true, exportColumn: 'card_expiry' },
  { key: 'cardCvv', group: 'payment', labelKey: 'tools.address.fields.card_cvv', sensitive: true, defaultVisible: true, exportColumn: 'card_cvv' },

  { key: 'occupation', group: 'work', labelKey: 'tools.address.fields.occupation', defaultVisible: true, exportColumn: 'occupation' },
  { key: 'companyName', group: 'work', labelKey: 'tools.address.fields.company_name', defaultVisible: true, exportColumn: 'company_name' },
  { key: 'companySize', group: 'work', labelKey: 'tools.address.fields.company_size', defaultVisible: true, exportColumn: 'company_size' },
  { key: 'employmentStatus', group: 'work', labelKey: 'tools.address.fields.employment_status', defaultVisible: true, exportColumn: 'employment_status' },
  { key: 'monthlySalary', group: 'work', labelKey: 'tools.address.fields.monthly_salary', defaultVisible: true, exportColumn: 'monthly_salary' },

  { key: 'username', group: 'online', labelKey: 'tools.address.fields.username', defaultVisible: true, exportColumn: 'username' },
  { key: 'password', group: 'online', labelKey: 'tools.address.fields.password', sensitive: true, defaultVisible: true, exportColumn: 'password' },
  { key: 'personalHomepage', group: 'online', labelKey: 'tools.address.fields.personal_homepage', defaultVisible: true, exportColumn: 'homepage' },
  { key: 'securityQuestion', group: 'online', labelKey: 'tools.address.fields.security_question', defaultVisible: true, exportColumn: 'security_question' },
  { key: 'securityAnswer', group: 'online', labelKey: 'tools.address.fields.security_answer', sensitive: true, defaultVisible: true, exportColumn: 'security_answer' },

  { key: 'height', group: 'physical', labelKey: 'tools.address.fields.height', defaultVisible: true, exportColumn: 'height' },
  { key: 'weight', group: 'physical', labelKey: 'tools.address.fields.weight', defaultVisible: true, exportColumn: 'weight' },
  { key: 'bloodType', group: 'physical', labelKey: 'tools.address.fields.blood_type', defaultVisible: true, exportColumn: 'blood_type' },

  { key: 'os', group: 'device', labelKey: 'tools.address.fields.os', defaultVisible: true, exportColumn: 'os' },
  { key: 'guid', group: 'device', labelKey: 'tools.address.fields.guid', defaultVisible: true, exportColumn: 'guid' },
  { key: 'userAgent', group: 'device', labelKey: 'tools.address.fields.user_agent', defaultVisible: true, exportColumn: 'user_agent' },

  { key: 'educationLevel', group: 'education', labelKey: 'tools.address.fields.education_level', defaultVisible: true, exportColumn: 'education' },
] as const

export const ADDRESS_FIELD_KEYS = ADDRESS_FIELD_DEFINITIONS.map((field) => field.key) as readonly AddressFieldKey[]

export const ADDRESS_FIELD_DEFINITION_MAP: Readonly<Record<AddressFieldKey, AddressFieldDefinition>> =
  Object.fromEntries(ADDRESS_FIELD_DEFINITIONS.map((field) => [field.key, field])) as Record<
    AddressFieldKey,
    AddressFieldDefinition
  >

export const DEFAULT_ADDRESS_FIELD_KEYS: readonly AddressFieldKey[] = ADDRESS_FIELD_DEFINITIONS.filter(
  (field) => field.defaultVisible,
).map((field) => field.key)

export function isAddressFieldKey(value: string): value is AddressFieldKey {
  return Object.prototype.hasOwnProperty.call(ADDRESS_FIELD_DEFINITION_MAP, value)
}

/** An empty selection means "everything the generator defaults to". */
export function resolveFieldKeys(keys?: readonly AddressFieldKey[] | null): AddressFieldKey[] {
  if (!keys || keys.length === 0) return [...DEFAULT_ADDRESS_FIELD_KEYS]
  return keys.filter(isAddressFieldKey)
}

export function fieldKeysForGroup(group: AddressFieldGroup): AddressFieldKey[] {
  return ADDRESS_FIELD_DEFINITIONS.filter((field) => field.group === group).map((field) => field.key)
}
