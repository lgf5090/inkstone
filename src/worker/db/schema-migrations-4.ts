import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_4_A } from './schema-migrations-4a'
import { SCHEMA_MIGRATIONS_4_B } from './schema-migrations-4b'

export const SCHEMA_MIGRATIONS_4: readonly SchemaMigration[] = [...SCHEMA_MIGRATIONS_4_A, ...SCHEMA_MIGRATIONS_4_B]
