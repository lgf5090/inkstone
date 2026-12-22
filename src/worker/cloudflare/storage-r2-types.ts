/** R2 bucket and object metadata types. */

export interface R2Bucket {
  name: string
  creation_date?: string
  location?: string
}

export interface R2ObjectInfo {
  key: string
  size: number
  etag: string
  last_modified: string
  content_type: string
}

export interface R2ListPage {
  objects: R2ObjectInfo[]
  delimited_prefixes: string[]
  cursor: string | null
}
