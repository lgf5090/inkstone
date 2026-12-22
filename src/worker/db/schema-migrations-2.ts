import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_2_A } from './schema-migrations-2a'
import { SCHEMA_MIGRATIONS_2_B } from './schema-migrations-2b'

export const SCHEMA_MIGRATIONS_2: readonly SchemaMigration[] = [...SCHEMA_MIGRATIONS_2_A, ...SCHEMA_MIGRATIONS_2_B]
