import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_5_A } from './schema-migrations-5a'
import { SCHEMA_MIGRATIONS_5_B } from './schema-migrations-5b'

export const SCHEMA_MIGRATIONS_5: readonly SchemaMigration[] = [...SCHEMA_MIGRATIONS_5_A, ...SCHEMA_MIGRATIONS_5_B]
