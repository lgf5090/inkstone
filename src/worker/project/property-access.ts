/**
 * The write half of field permissions: a property may name the roles allowed to edit it, and a caller
 * that is not one of them must be refused before the row is touched. Reads are redacted in `bundle.ts`
 * by the same rule, so a hidden property cannot be edited by guessing its id either.
 */
import type { ProjectProperty, ProjectRole } from '@shared/project/model'
import { projectPropertyEditableBy } from '@shared/project/property-config'
import { ApiError } from '../lib/errors'
import { readBoardProperties } from './boards'

/** The pure form of the write check, for callers that already hold the board's properties. */
export function assertProjectValuesWritableFor(
  properties: readonly ProjectProperty[],
  role: ProjectRole,
  values: Record<string, unknown> | undefined,
): void {
  if (!values) return
  const byId = new Map(properties.map((property) => [property.id, property]))
  for (const propertyId of Object.keys(values)) {
    const property = byId.get(propertyId)
    if (!property) throw ApiError.badRequest(`unknown property ${propertyId}`)
    if (!projectPropertyEditableBy(property, role)) {
      throw ApiError.forbidden(`property ${propertyId} is not editable by this role`)
    }
    if (property.type === 'estimate' && values[propertyId] !== null) {
      const raw = values[propertyId]
      const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN
      if (!Number.isFinite(numeric) || numeric < 0 || (typeof raw === 'string' && raw.trim() === '')) {
        throw ApiError.badRequest(`property ${propertyId} must be a non-negative number`)
      }
    }
  }
}

export async function assertProjectValuesWritable(
  db: D1Database,
  boardId: string,
  role: ProjectRole,
  values: Record<string, unknown> | undefined,
): Promise<void> {
  if (!values) return
  assertProjectValuesWritableFor(await readBoardProperties(db, boardId), role, values)
}
