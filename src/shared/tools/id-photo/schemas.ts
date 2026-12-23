import { z } from 'zod'

const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
const HexColor = z.string().regex(HEX_COLOR)

export const ID_PHOTO_SPEC_MIN_MM = 10
export const ID_PHOTO_SPEC_MAX_MM = 200
export const ID_PHOTO_SPEC_MIN_DPI = 72
export const ID_PHOTO_SPEC_MAX_DPI = 1200
export const ID_PHOTO_MAX_PIXELS = 10_000
export const ID_PHOTO_MAX_FILE_KB = 20_480

export const IdPhotoCategorySchema = z.enum([
  'cn_standard',
  'exam_cert',
  'intl_passport',
  'visa',
  'custom',
])

const optionalRange = (min: number, max: number) => z.number().min(min).max(max).optional()

const MAX_UPLOAD_CHARS = 6_000_000

export const IdPhotoAdjustOptionsSchema = z.object({
  specId: z.string().min(1).max(60),
  bgColor: HexColor,
  bgType: z.enum(['solid', 'gradient']),
  bgGradientEndColor: HexColor.optional(),
  feathering: optionalRange(0, 100),
  brightness: optionalRange(-100, 100),
  contrast: optionalRange(-100, 100),
  smoothness: optionalRange(0, 100),
  whitening: optionalRange(0, 100),
  sharpness: optionalRange(0, 100),
  attireId: z.string().max(60).optional(),
  attireScale: optionalRange(0.5, 2),
  attireOffsetX: optionalRange(-500, 500),
  attireOffsetY: optionalRange(-500, 500),
  cropX: optionalRange(0, 20000),
  cropY: optionalRange(0, 20000),
  cropWidth: optionalRange(1, 20000),
  cropHeight: optionalRange(1, 20000),
  rotation: optionalRange(-360, 360),
})

export const IdPhotoOptionsPatchSchema = IdPhotoAdjustOptionsSchema.partial()

export const IdPhotoSpecSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    nameKey: z.string().optional(),
    category: IdPhotoCategorySchema,
    countryCode: z.string().default(''),
    countryNameKey: z.string().default(''),
    flagEmoji: z.string().optional(),
    widthMm: z.number().min(ID_PHOTO_SPEC_MIN_MM).max(ID_PHOTO_SPEC_MAX_MM),
    heightMm: z.number().min(ID_PHOTO_SPEC_MIN_MM).max(ID_PHOTO_SPEC_MAX_MM),
    widthPx: z.number().int().min(1).max(ID_PHOTO_MAX_PIXELS),
    heightPx: z.number().int().min(1).max(ID_PHOTO_MAX_PIXELS),
    dpi: z.number().int().min(ID_PHOTO_SPEC_MIN_DPI).max(ID_PHOTO_SPEC_MAX_DPI).default(300),
    recommendedBgColors: z.array(HexColor).default(['#ffffff']),
    faceRatioMin: z.number().min(0).max(1).default(0.6),
    faceRatioMax: z.number().min(0).max(1).default(0.8),
    fileSizeMinKb: z.number().optional(),
    fileSizeMaxKb: z.number().optional(),
    aspectRatioLabel: z.string().optional(),
    descriptionKey: z.string().optional(),
    isBuiltin: z.boolean().optional(),
    isFavorite: z.boolean().optional(),
  })
  .refine((spec) => spec.faceRatioMin <= spec.faceRatioMax, {
    message: 'faceRatioMin must not exceed faceRatioMax',
    path: ['faceRatioMax'],
  })

export const CreateIdPhotoRecordSchema = z.object({
  title: z.string().trim().max(120).default(''),
  specId: z.string().min(1).max(60),
  specName: z.string().trim().max(120).default(''),
  widthPx: z.number().int().min(1).max(ID_PHOTO_MAX_PIXELS),
  heightPx: z.number().int().min(1).max(ID_PHOTO_MAX_PIXELS),
  widthMm: z.number().min(0).max(ID_PHOTO_SPEC_MAX_MM).default(0),
  heightMm: z.number().min(0).max(ID_PHOTO_SPEC_MAX_MM).default(0),
  dpi: z.number().int().min(ID_PHOTO_SPEC_MIN_DPI).max(ID_PHOTO_SPEC_MAX_DPI).default(300),
  bgColor: HexColor,
  options: IdPhotoOptionsPatchSchema.default({}),
  fileData: z.string().min(32).max(MAX_UPLOAD_CHARS),
  printFileData: z.string().max(MAX_UPLOAD_CHARS).optional(),
})

export const QueryIdPhotoRecordsSchema = z.object({
  specId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  cursor: z.string().min(1).max(120).optional(),
  search: z.string().optional(),
})

export const CreateCustomSpecSchema = z
  .object({
    name: z.string().trim().min(1).max(50),
    category: IdPhotoCategorySchema.default('custom'),
    countryCode: z.string().max(10).default(''),
    widthMm: z.number().min(ID_PHOTO_SPEC_MIN_MM).max(ID_PHOTO_SPEC_MAX_MM),
    heightMm: z.number().min(ID_PHOTO_SPEC_MIN_MM).max(ID_PHOTO_SPEC_MAX_MM),
    dpi: z.number().int().min(ID_PHOTO_SPEC_MIN_DPI).max(ID_PHOTO_SPEC_MAX_DPI).default(300),
    recommendedBgColors: z.array(HexColor).max(6).default(['#ffffff']),
    faceRatioMin: z.number().min(0).max(1).default(0.6),
    faceRatioMax: z.number().min(0).max(1).default(0.8),
    fileSizeMaxKb: z.number().int().min(1).max(ID_PHOTO_MAX_FILE_KB).optional(),
  })
  .refine((spec) => spec.faceRatioMin <= spec.faceRatioMax, {
    message: 'faceRatioMin must not exceed faceRatioMax',
    path: ['faceRatioMax'],
  })

export const UpdateIdPhotoSettingsSchema = z.object({
  defaultSpecId: z.string().trim().min(1).max(60).optional(),
  defaultBgColor: HexColor.optional(),
  defaultExportFormat: z.enum(['jpg', 'jpeg', 'png', 'webp']).optional(),
  printPaperSize: z.enum(['5inch', '6inch', 'a4']).optional(),
})

export const MAX_RECORDS_PER_USER = 200
export const MAX_CUSTOM_SPECS_PER_USER = 50

export const UpdateCustomSpecSchema = z.object({
  name: z.string().min(1).max(50).optional(),
  isFavorite: z.boolean().optional(),
})

export const RenameIdPhotoRecordSchema = z.object({
  title: z.string().trim().min(1).max(120),
})

