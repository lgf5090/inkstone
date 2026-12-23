import { describe, expect, it } from 'vitest'
import { schemaToHtml } from './export-doc-html'
import type { SchemaModel } from '@shared/development/database/types'

describe('schemaToHtml', () => {
  it('renders tables, indexes, foreign keys and escapes markup', () => {
    const schema: SchemaModel = {
      tables: [{
        name: 'orders',
        sql: 'CREATE TABLE orders (id INTEGER PRIMARY KEY)',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true, pkPosition: 1, notNull: false, default: null, unique: false, generated: null, autoIncrement: false },
          { name: 'user<script>', type: 'TEXT', pk: false, pkPosition: 0, notNull: true, default: null, unique: false, generated: null, autoIncrement: false, references: { table: 'users', column: 'id' } },
        ],
        tableConstraints: [],
        withoutRowid: false,
        strict: false,
      }],
      views: [{ name: 'recent', sql: 'CREATE VIEW recent AS SELECT * FROM orders' }],
      triggers: [],
      indexes: [{ name: 'idx_orders_user', unique: true, columns: ['user<script>'], origin: 'c', sql: null, table: 'orders' }],
    }
    const html = schemaToHtml(schema, 'Shop')
    expect(html).toContain('<code>orders</code>')
    expect(html).toContain('idx_orders_user')
    expect(html).toContain('Foreign keys')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('user<script>')
    expect(html).toContain('class="mermaid"')
  })
})