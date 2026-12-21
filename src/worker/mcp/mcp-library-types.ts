/** Shared MCP library context, limits and row shapes. */
import { type McpWriteContext } from './writes'
export interface LibraryContext extends McpWriteContext {
  origin: string
}

/** Matches parseFrontMatter's own 64 KiB safety limit, so scanning never truncates. */
export const FRONT_MATTER_SCAN_CHARS = 65_536

export const FRONT_MATTER_SCAN_NOTES = 500

export const INDEXED_PROPERTY_KEY_CHARS_MAX = 128

export interface FolderRow {
  id: string
  parent_id: string | null
  name: string
  icon: string | null
  color: string | null
  position: number
  created_at: number
  updated_at: number
}
