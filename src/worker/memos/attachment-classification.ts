const IMAGE_ATTACHMENT = `(a.mime LIKE 'image/%' OR LOWER(a.filename) LIKE '%.heic' OR LOWER(a.filename) LIKE '%.heif')`

export const MEMO_IMAGE_ATTACHMENT_SQL = IMAGE_ATTACHMENT
export const MEMO_MEDIA_ATTACHMENT_SQL = `(${IMAGE_ATTACHMENT} OR a.mime LIKE 'video/%')`
export const MEMO_AUDIO_ATTACHMENT_SQL = `a.mime LIKE 'audio/%'`
export const MEMO_DOCUMENT_ATTACHMENT_SQL = `(NOT ${IMAGE_ATTACHMENT} AND a.mime NOT LIKE 'video/%' AND a.mime NOT LIKE 'audio/%')`
