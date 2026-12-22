import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_3_A } from './schema-migrations-3a'
import { SCHEMA_MIGRATIONS_3_B } from './schema-migrations-3b'

export const SCHEMA_MIGRATIONS_3: readonly SchemaMigration[] = [...SCHEMA_MIGRATIONS_3_A, ...SCHEMA_MIGRATIONS_3_B]
