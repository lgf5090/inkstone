import { z } from 'zod'
import { ADDRESS_COUNTRY_CODES, ADDRESS_LIMITS } from './constants'
import { ADDRESS_FIELD_KEYS } from './fields'
import { ADDRESS_HISTORY_RETENTION_DAYS, ADDRESS_SHARE_EXPIRY_DAYS } from './constants'
import { isKnownAddressDistrict, isKnownAddressRegion } from './engine/validation'
import {
  isValidAddressCategory,
  isValidAddressTag,
  normalizeAddressCategory,
  normalizeAddressTags,
} from './record-meta'

export const AddressCountryCodeSchema = z.enum(ADDRESS_COUNTRY_CODES)
export const AddressDisplayModeSchema = z.enum(['ui', 'native'])
export const AddressFieldKeySchema = z.enum(ADDRESS_FIELD_KEYS)
export const AddressExportFormatSchema = z.enum(['csv', 'json', 'txt'])
export const AddressGenderSchema = z.enum(['male', 'female'])
export const AddressLocaleSchema = z.enum(['zh-CN', 'en-US'])

const text = (max: number) => z.string().trim().max(max)
const optionalText = (max: number) => z.string().trim().max(max).optional()

export const AddressTagsSchema = z
  .array(z.string().trim().max(ADDRESS_LIMITS.maxTagLength * 2))
  .max(ADDRESS_LIMITS.maxTags * 4)
  .transform(normalizeAddressTags)
  .refine((tags) => tags.length <= ADDRESS_LIMITS.maxTags, { message: 'Too many tags' })
  .refine((tags) => tags.every(isValidAddressTag), { message: 'Invalid tag' })

export const AddressCategorySchema = z
  .string()
  .trim()
  .max(ADDRESS_LIMITS.maxCategoryLength * 2)
  .transform(normalizeAddressCategory)
  .refine(isValidAddressCategory, { message: 'Invalid category' })

export const GeneratedAddressSchema = z.object({
  country: AddressCountryCodeSchema,
  countryName: text(120),
  regionCode: text(16),
  regionName: text(160),
  state: text(160),
  stateCode: text(16),
  stateFull: text(160).default(''),
  city: text(160),
  district: text(160).default(''),
  street: text(240),
  addressAlias: text(240).default(''),
  zip: text(24),
  fullAddress: text(800),
  translatedAddress: text(800).default(''),
  translatedAddressZh: text(800).default(''),

  firstName: text(80),
  lastName: text(80),
  fullNameTransliterated: text(160).default(''),
  gender: AddressGenderSchema,
  birthday: text(24),
  title: text(24),
  hairColor: text(24),

  phone: text(48),
  email: text(160),
  fax: text(48),
  tempEmail: text(160),

  idLabel: text(40),
  idNumber: text(64),
  passportNumber: text(40),

  cardBrand: text(40),
  cardNumber: text(40),
  cardExpiry: text(12),
  cardCvv: text(8),

  occupation: text(120),
  companyName: text(120),
  companySize: text(40),
  employmentStatus: text(40),
  monthlySalary: text(60),

  username: text(80),
  password: text(80),
  personalHomepage: text(200),
  securityQuestion: text(200),
  securityAnswer: text(120),

  height: text(40),
  weight: text(40),
  bloodType: text(8),

  os: text(80),
  guid: text(64),
  userAgent: text(320),

  educationLevel: text(80),

  seed: text(ADDRESS_LIMITS.maxSeedLength),
  generatedAt: z.number().int().nonnegative(),
})

export const AddressRecordCreateSchema = z.object({
  label: optionalText(ADDRESS_LIMITS.maxLabelLength),
  note: optionalText(ADDRESS_LIMITS.maxNoteLength),
  category: AddressCategorySchema.optional(),
  tags: AddressTagsSchema.optional(),
  displayMode: AddressDisplayModeSchema,
  data: GeneratedAddressSchema,
})

export const AddressRecordUpdateSchema = z.object({
  label: optionalText(ADDRESS_LIMITS.maxLabelLength),
  note: optionalText(ADDRESS_LIMITS.maxNoteLength),
  category: AddressCategorySchema.optional(),
  tags: AddressTagsSchema.optional(),
  isPinned: z.boolean().optional(),
})

const addressRecordIdSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)
const addressRecordIdsSchema = z
  .array(addressRecordIdSchema)
  .min(1)
  .max(ADDRESS_LIMITS.maxBatchDelete)

export const AddressRecordBatchDeleteSchema = z.object({
  ids: addressRecordIdsSchema,
})

export const AddressRecordBatchUpdateSchema = z
  .object({
    ids: addressRecordIdsSchema,
    category: AddressCategorySchema.optional(),
    addTags: AddressTagsSchema.optional(),
    removeTags: AddressTagsSchema.optional(),
  })
  .refine(
    (value) =>
      value.category !== undefined ||
      (value.addTags?.length ?? 0) > 0 ||
      (value.removeTags?.length ?? 0) > 0,
    { message: 'No changes' },
  )

export const AddressRecordImportItemSchema = AddressRecordCreateSchema.extend({
  lastUsedAt: z.number().int().nonnegative().optional(),
})

export const AddressImportSchema = z.object({
  version: z.literal(1).optional(),
  records: z
    .array(AddressRecordImportItemSchema)
    .min(1)
    .max(ADDRESS_LIMITS.maxImportRecords),
})

export const AddressListQuerySchema = z.object({
  query: optionalText(ADDRESS_LIMITS.maxSearchLength),
  country: AddressCountryCodeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
})

export const AddressRecordQuerySchema = AddressListQuerySchema.extend({
  pinned: z.enum(['0', '1']).optional(),
  sort: z.enum(['recent', 'oldest', 'pinned', 'last_used']).optional(),
  category: AddressCategorySchema.optional(),
  tag: z.string().trim().max(ADDRESS_LIMITS.maxTagLength * 2).optional(),
})

const AddressHistoryItemSchema = z.union([
  z.object({ displayMode: AddressDisplayModeSchema, address: GeneratedAddressSchema }),
  GeneratedAddressSchema.transform((address) => ({ displayMode: 'ui' as const, address })),
])

export const AddressHistoryAppendSchema = z.object({
  items: z
    .array(AddressHistoryItemSchema)
    .min(1)
    .max(ADDRESS_LIMITS.maxHistoryItemsPerRequest),
})

export const AddressShareCreateSchema = z.object({
  expiresInDays: z.union(ADDRESS_SHARE_EXPIRY_DAYS.map((days) => z.literal(days)) as [
    z.ZodLiteral<1>,
    z.ZodLiteral<7>,
    z.ZodLiteral<30>,
  ]),
})

export const AddressExportCreateSchema = z
  .object({
    country: AddressCountryCodeSchema,
    regionCode: z.string().trim().max(16).optional().nullable(),
    districtCode: z.string().trim().max(16).optional().nullable(),
    displayMode: AddressDisplayModeSchema,
    locale: AddressLocaleSchema.default('zh-CN'),
    count: z.number().int().min(1).max(ADDRESS_LIMITS.maxBatchCount),
    format: AddressExportFormatSchema,
    fieldKeys: z.array(AddressFieldKeySchema).min(1).max(ADDRESS_FIELD_KEYS.length),
    seed: optionalText(ADDRESS_LIMITS.maxSeedLength),
    includeSensitive: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (!isKnownAddressRegion(value.country, value.regionCode)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['regionCode'], message: 'Unknown region' })
    }
    if (!isKnownAddressDistrict(value.country, value.districtCode, value.regionCode)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['districtCode'], message: 'Unknown district' })
    }
  })

export const AddressSettingsUpdateSchema = z
  .object({
    defaultCountry: AddressCountryCodeSchema,
    defaultRegion: z.string().trim().max(16),
    displayMode: AddressDisplayModeSchema,
    fieldKeys: z.array(AddressFieldKeySchema).max(ADDRESS_FIELD_KEYS.length),
    autoSaveHistory: z.boolean(),
    historyRetentionDays: z.union(
      ADDRESS_HISTORY_RETENTION_DAYS.map((days) => z.literal(days)) as [
        z.ZodLiteral<7>,
        z.ZodLiteral<30>,
        z.ZodLiteral<90>,
        z.ZodLiteral<365>,
      ],
    ),
    shareExpiryDays: z.union(ADDRESS_SHARE_EXPIRY_DAYS.map((days) => z.literal(days)) as [
      z.ZodLiteral<1>,
      z.ZodLiteral<7>,
      z.ZodLiteral<30>,
    ]),
    defaultExportFormat: AddressExportFormatSchema,
    includeSensitiveInExport: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (!isKnownAddressRegion(value.defaultCountry, value.defaultRegion)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['defaultRegion'], message: 'Unknown region' })
    }
  })

export type GeneratedAddressInput = z.infer<typeof GeneratedAddressSchema>
