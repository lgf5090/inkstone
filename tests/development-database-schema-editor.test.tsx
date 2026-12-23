// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ParsedTable, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { SchemaEditor } from '../src/client/features/development/database/SchemaEditor'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import type { StudioDriver } from '../src/client/features/development/database/drivers'

function table(sql: string): ParsedTable {
  const parsed = parseCreateTable(sql)
  if (!parsed) throw new Error(`could not parse ${sql}`)
  return parsed
}

const USERS = table('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE)')
const ORDERS = table('CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users (id))')

function schema(): SchemaModel {
  return {
    tables: [USERS, ORDERS],
    views: [],
    triggers: [],
    indexes: [
      { name: 'idx_orders_user', unique: false, columns: ['user_id'], origin: 'c', sql: 'CREATE INDEX idx_orders_user ON orders (user_id)', table: 'orders' },
    ],
  }
}

let rendered: RenderedElement | null = null

function mount(selectedTable: ParsedTable = USERS, driverType: 'sqlite' | 'turso' = 'sqlite', schemaModel: SchemaModel = schema()) {
  const transaction = vi.fn(async () => undefined)
  const query = vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 }))
  const driver = {
    type: driverType,
    label: 'test',
    query,
    transaction,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  } as unknown as StudioDriver
  const onSchemaChanged = vi.fn()
  rendered = renderElement(
    <SchemaEditor
      driver={driver}
      table={selectedTable}
      schemaModel={schemaModel}
      ensureWritable={async () => true}
      onSchemaChanged={onSchemaChanged}
      onError={() => undefined}
    />,
  )
  return { container: rendered.container, transaction, query, onSchemaChanged }
}

function button(label: string, root: HTMLElement | Document = document.body): HTMLButtonElement {
  const found = [...(root as unknown as ParentNode).querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.getAttribute('aria-label') === label || (entry.textContent ?? '').trim() === label,
  )
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function click(label: string, root: HTMLElement | Document = document.body): void {
  act(() => button(label, root).click())
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function typeIntoTextarea(input: HTMLTextAreaElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function menuItem(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')].find(
    (entry) => (entry.textContent ?? '').trim() === label,
  )
  if (!found) throw new Error(`missing menu item ${label}`)
  return found
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SchemaEditor tabs', () => {
  it('renders the field editor with the existing columns', () => {
    const { container } = mount()
    expect(container.textContent).toContain('users')
    const values = [...container.querySelectorAll<HTMLInputElement>('input')].map((input) => input.value)
    expect(values).toContain('id')
    expect(values).toContain('email')
    expect([...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
      t('development.database.editor.tab_fields'),
      t('development.database.editor.tab_indexes'),
      t('development.database.editor.tab_foreign_keys'),
      t('development.database.editor.tab_constraints'),
      t('development.database.app.sql_definition'),
    ])
  })

  it('adds an index and previews the DDL', async () => {
    const { container, transaction } = mount()
    click(t('development.database.editor.tab_indexes'), container)
    click(t('development.database.editor.add_index'), container)
    const nameInput = document.body.querySelector<HTMLInputElement>(`[role="dialog"] input[aria-label="${t('development.database.index.name')}"]`)
    expect(nameInput).toBeTruthy()
    typeInto(nameInput!, 'idx_users_email')
    click(`${t('development.database.index.column')} 1`)
    act(() => menuItem('email').click())
    click(t('development.database.index.save'))
    await settle()

    click(t('development.database.schema.save_changes'), container)
    expect(document.body.textContent).toContain('CREATE INDEX "idx_users_email" ON "users" ("email")')
    click(t('development.database.diagram.execute'))
    await settle()
    expect(transaction).toHaveBeenCalledTimes(1)
  })

  it('edits expression and partial index SQL and keeps a read-only preview', async () => {
    const sql = 'CREATE INDEX idx_users_email ON users (lower(email) COLLATE NOCASE DESC) WHERE email IS NOT NULL'
    const model = schema()
    model.indexes = [{ name: 'idx_users_email', unique: false, columns: [], origin: 'c', sql, table: 'users' }]
    const { container } = mount(USERS, 'sqlite', model)
    click(t('development.database.editor.tab_indexes'), container)
    expect(container.querySelector('pre')?.textContent).toContain('WHERE email IS NOT NULL')
    const row = [...container.querySelectorAll('div')].find((entry) => entry.textContent === 'idx_users_email')
    expect(row).toBeTruthy()
    click(t('development.database.editor.edit'), row!)
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    const textarea = dialog.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t('development.database.app.sql_definition')}"]`)
    expect(textarea?.value).toBe(sql)
    expect(textarea?.readOnly).toBe(false)
    typeIntoTextarea(textarea!, 'CREATE UNIQUE INDEX idx_users_email ON users (lower(email) COLLATE BINARY DESC) WHERE email IS NOT NULL')
    click(t('development.database.index.save'), dialog)
    await settle()

    click(t('development.database.schema.save_changes'), container)
    expect(document.body.textContent).toContain('CREATE UNIQUE INDEX idx_users_email ON users (lower(email) COLLATE BINARY DESC) WHERE email IS NOT NULL;')
  })

  it('shows and preserves generated and table option properties', async () => {
    const metrics = table(`CREATE TABLE metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      amount INTEGER NOT NULL,
      doubled INTEGER GENERATED ALWAYS AS (amount * 2) STORED
    ) STRICT`)
    mount(metrics, 'sqlite', { tables: [metrics], views: [], triggers: [], indexes: [] })
    expect(document.body.querySelector(`button[role="checkbox"][aria-label="AUTOINCREMENT id"]`)).toBeTruthy()
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="GENERATED doubled"]')?.value).toBe('(amount * 2) STORED')
    expect(document.body.querySelector('button[role="checkbox"][aria-label="STRICT"]')).toBeTruthy()

    rendered?.unmount()
    const memberships = table('CREATE TABLE memberships (user_id INTEGER, tenant_id INTEGER, PRIMARY KEY (user_id, tenant_id)) WITHOUT ROWID')
    mount(memberships, 'sqlite', { tables: [memberships], views: [], triggers: [], indexes: [] })
    expect(document.body.querySelector('button[role="checkbox"][aria-label="WITHOUT ROWID"]')).toBeTruthy()
  })

  it('creates a table with generated, AUTOINCREMENT and STRICT options through preview', async () => {
    const { container, transaction, query } = mount()
    click(t('development.database.schema.create_table'), container)
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    typeInto(dialog.querySelector<HTMLInputElement>(`input[aria-label="${t('development.database.schema.table_name')}"]`)!, 'metrics')
    act(() => dialog.querySelector<HTMLButtonElement>('button[role="checkbox"][aria-label="AUTOINCREMENT id"]')!.click())
    act(() => dialog.querySelector<HTMLButtonElement>('button[role="checkbox"][aria-label="STRICT"]')!.click())
    typeInto(dialog.querySelector<HTMLInputElement>('input[aria-label="GENERATED name"]')!, "(upper('x')) VIRTUAL")
    click(t('development.database.schema.create'), dialog)
    await settle()
    expect(document.body.textContent).toContain('AUTOINCREMENT')
    expect(document.body.textContent).toContain("GENERATED ALWAYS AS (upper('x')) VIRTUAL")
    expect(document.body.textContent).toContain('STRICT')
    expect(transaction).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it('previews table deletion and blocks it when a view depends on the table', async () => {
    const independent = mount(ORDERS)
    click(t('development.database.schema.drop_table'), independent.container)
    await settle()
    expect(document.body.textContent).toContain('DROP TABLE "orders";')
    expect(independent.query).not.toHaveBeenCalled()
    expect(independent.transaction).not.toHaveBeenCalled()
    click(t('development.database.common.cancel'), document.body.querySelector<HTMLElement>('[role="dialog"]')!)

    const model = schema()
    model.views = [{ name: 'order_view', sql: 'CREATE VIEW order_view AS SELECT id FROM orders' }]
    const dependent = mount(ORDERS, 'sqlite', model)
    click(t('development.database.schema.drop_table'), dependent.container)
    await settle()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(dependent.query).not.toHaveBeenCalled()
    expect(dependent.transaction).not.toHaveBeenCalled()
  })

  it('blocks deleting a table referenced by another table foreign key', async () => {
    const referenced = mount(USERS)
    click(t('development.database.schema.drop_table'), referenced.container)
    await settle()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.textContent).not.toContain('DROP TABLE "users";')
    expect(referenced.query).not.toHaveBeenCalled()
    expect(referenced.transaction).not.toHaveBeenCalled()
  })

  it('saves a view renamed with only a letter case change without reporting a duplicate', async () => {
    const model = schema()
    model.views = [{ name: 'OrderView', sql: 'CREATE VIEW OrderView AS SELECT id FROM orders' }]
    const { container } = mount(ORDERS, 'sqlite', model)
    click(t('development.database.app.sql_definition'), container)
    click(t('development.database.editor.edit_named', { name: 'OrderView' }), container)
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    const textarea = dialog.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t('development.database.app.sql_definition')}"]`)!
    typeIntoTextarea(textarea, 'CREATE VIEW orderview AS SELECT id FROM orders')
    click(t('development.database.common.save'), dialog)
    await settle()

    const preview = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(document.body.textContent).not.toContain(t('development.database.diagram.name_exists'))
    expect(preview?.textContent ?? '').toContain('DROP VIEW "OrderView";')
    expect(preview?.textContent ?? '').toContain('CREATE VIEW orderview')
  })

  it('adds a unique constraint and rebuilds the table', async () => {
    const { container } = mount()
    click(t('development.database.editor.tab_constraints'), container)
    click(t('development.database.editor.add_unique'), container)
    click(`${t('development.database.constraint.column')} 1`)
    act(() => menuItem('email').click())
    click(t('development.database.constraint.save'))
    await settle()

    click(t('development.database.schema.save_changes'), container)
    expect(document.body.textContent).toContain('UNIQUE ("email")')
    expect(document.body.textContent).toContain('users__rebuild')
  })

  it('renames the table without rebuilding it', async () => {
    const { container } = mount()
    click(t('development.database.editor.rename_table'), container)
    const input = document.body.querySelector<HTMLInputElement>(`[role="dialog"] input[aria-label="${t('development.database.schema.table_name')}"]`)!
    typeInto(input, 'accounts')
    click(t('development.database.diagram.rename'), document.body.querySelector<HTMLElement>('[role="dialog"]')!)
    await settle()

    click(t('development.database.schema.save_changes'), container)
    expect(document.body.textContent).toContain('ALTER TABLE "users" RENAME TO "accounts"')
  })

  it('adds a foreign key through the table designer', async () => {
    const { container } = mount()
    click(t('development.database.editor.tab_foreign_keys'), container)
    expect(container.textContent).toContain(t('development.database.editor.no_foreign_keys'))
    click(t('development.database.editor.add_foreign_key'), container)
    click(t('development.database.diagram.target_table'))
    act(() => menuItem('orders').click())
    click(`${t('development.database.diagram.source_columns')} 1`)
    act(() => menuItem('id').click())
    click(`${t('development.database.diagram.target_columns')} 1`)
    act(() => menuItem('id').click())
    click(t('development.database.diagram.save_relation'))
    await settle()

    click(t('development.database.schema.save_changes'), container)
    expect(document.body.textContent).toContain('FOREIGN KEY ("id") REFERENCES "orders" ("id")')
  })

  it('creates, edits and deletes SQL definitions only through a confirmed preview', async () => {
    const model = schema()
    model.views = [{ name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT id FROM users' }]
    model.triggers = [{
      name: 'user_trigger',
      sql: 'CREATE TRIGGER user_trigger AFTER INSERT ON users BEGIN SELECT 1; END',
      table: 'users',
    }]
    const { container, transaction, onSchemaChanged } = mount(USERS, 'sqlite', model)
    click(t('development.database.app.sql_definition'), container)

    click('CREATE VIEW')
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    typeIntoTextarea(
      dialog.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t('development.database.app.sql_definition')}"]`)!,
      'CREATE VIEW active_users AS SELECT id FROM users WHERE id > 0',
    )
    click(t('development.database.common.save'), dialog)
    await settle()
    expect(document.body.textContent).toContain('CREATE VIEW active_users AS SELECT id FROM users WHERE id > 0;')
    expect(transaction).not.toHaveBeenCalled()
    click(t('development.database.diagram.execute'))
    await settle()
    expect(transaction).toHaveBeenCalledTimes(1)
    expect(onSchemaChanged).toHaveBeenCalledTimes(1)

    click('EDIT user_trigger')
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    typeIntoTextarea(
      dialog.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t('development.database.app.sql_definition')}"]`)!,
      'CREATE TRIGGER user_trigger BEFORE INSERT ON users BEGIN SELECT 2; END',
    )
    click(t('development.database.common.save'), dialog)
    await settle()
    expect(document.body.textContent).toContain('DROP TRIGGER "user_trigger";')
    expect(document.body.textContent).toContain('CREATE TRIGGER user_trigger BEFORE INSERT ON users BEGIN SELECT 2; END;')
    expect(transaction).toHaveBeenCalledTimes(1)
    click(t('development.database.common.cancel'), document.body.querySelector<HTMLElement>('[role="dialog"]')!)

    click('DELETE user_view')
    await settle()
    expect(document.body.textContent).toContain('DROP VIEW "user_view";')
    expect(transaction).toHaveBeenCalledTimes(1)
  })

  it('keeps dependent view deletion manual instead of executing DROP VIEW', async () => {
    const model = schema()
    model.views = [
      { name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT id FROM users' },
      { name: 'user_ids', sql: 'CREATE VIEW user_ids AS SELECT id FROM user_view' },
    ]
    const { container, transaction, query } = mount(USERS, 'sqlite', model)
    click(t('development.database.app.sql_definition'), container)
    click('DELETE user_view')
    await settle()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(transaction).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it('blocks a remote rebuild with inbound foreign keys before opening the execute dialog', async () => {
    const { container, transaction } = mount(USERS, 'turso')
    const notNull = container.querySelector<HTMLButtonElement>(`button[role="checkbox"][aria-label="${t('development.database.schema.not_null')} email"]`)
    expect(notNull).toBeTruthy()
    act(() => notNull!.click())
    click(t('development.database.schema.save_changes'), container)
    await settle()

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(transaction).not.toHaveBeenCalled()
  })

  it('does not request foreign-key disabling for a supported remote rebuild', async () => {
    const { container, transaction } = mount(ORDERS, 'turso')
    const notNull = container.querySelector<HTMLButtonElement>(`button[role="checkbox"][aria-label="${t('development.database.schema.not_null')} user_id"]`)
    expect(notNull).toBeTruthy()
    act(() => notNull!.click())
    click(t('development.database.schema.save_changes'), container)
    expect(document.body.textContent).toContain('orders__rebuild')
    click(t('development.database.diagram.execute'))
    await settle()

    expect(transaction).toHaveBeenCalledWith(expect.any(Array), { confirmProduction: true, foreignKeysOff: false })
  })
})