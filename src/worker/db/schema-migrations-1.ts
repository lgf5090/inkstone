import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_1_A } from './schema-migrations-1a'
import { SCHEMA_MIGRATIONS_1_B } from './schema-migrations-1b'

export const SCHEMA_MIGRATIONS_1: readonly SchemaMigration[] = [...SCHEMA_MIGRATIONS_1_A, ...SCHEMA_MIGRATIONS_1_B]
