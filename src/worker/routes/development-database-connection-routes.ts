import { ConnectionFlagsSchema, ConnectionOrderSchema, ConnectionUnlockSchema, CreateConnectionSchema, D1DatabasesSchema, TestConnectionSchema, UpdateConnectionSchema } from '@shared/development/database/schemas'
import { MAX_CONNECTIONS } from '@shared/development/database/types'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { D1_REQUEST_TIMEOUT_MS, executeD1Query, listD1Databases } from '../development/database/d1'
import { assertTursoUrl, executeTursoQuery } from '../development/database/turso'
import { failureFromError } from '../development/database/query'
import { countConnections, deleteConnection, findMissingConnectionIds, insertConnection, listConnections, saveConnectionGuard, toConnectionView, updateConnection, updateConnectionFlags, updateConnectionOrder } from '../development/database/store'
import type { ConnectionPatch } from '../development/database/store'
import { openConnectionSecret, sealConnectionSecret } from '../development/database/credentials'
import { developmentDatabaseRoutes } from './development-database-router'
import { CONNECTION_BODY_LIMIT, acquireAccountLock, enforceWorkBudget, parseBody, pathId, queryFailure, requireConnection, userIdOf } from './development-database-support'

export function registerDevelopmentDatabaseConnectionRoutes(): void {
  developmentDatabaseRoutes.get('/health', (c) => c.json({ ok: true, data: { ready: true } }))
  
  developmentDatabaseRoutes.get('/connections', async (c) => {
    const connections = await listConnections(c.env.DB, userIdOf(c))
    return c.json({ ok: true, data: connections.map(toConnectionView) })
  })
  
  developmentDatabaseRoutes.post('/connections', async (c) => {
    await enforceWorkBudget(c, 'connections')
    const userId = userIdOf(c)
    const body = await parseBody(c, CreateConnectionSchema, CONNECTION_BODY_LIMIT)
    let tursoUrl = ''
    if (body.type === 'turso') {
      try {
        tursoUrl = assertTursoUrl(body.tursoUrl)
      } catch (error) {
        throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso URL is not valid')
      }
    }
    const release = await acquireAccountLock(c, `development-database-connection-lock:${userId}`, 'connection')
    try {
      if ((await countConnections(c.env.DB, userId)) >= MAX_CONNECTIONS) {
        throw new ApiError(400, 'database_connection_limit', `Connections are limited to ${MAX_CONNECTIONS} per account`)
      }
      const secret = body.secret.trim()
      if (!secret) throw ApiError.badRequest('The credential cannot be blank')
      const id = newId()
      const secretCiphertext = await sealConnectionSecret(c.env, id, secret)
      const now = Date.now()
      await insertConnection(c.env.DB, userId, {
        id,
        name: body.name,
        type: body.type,
        d1AccountId: body.type === 'd1' ? body.d1AccountId : '',
        d1DatabaseId: body.type === 'd1' ? body.d1DatabaseId : '',
        d1DatabaseName: body.type === 'd1' ? (body.d1DatabaseName ?? '') : '',
        tursoUrl,
        secretCiphertext,
        createdAt: now,
        updatedAt: now,
      })
      const connection = await requireConnection(c, id)
      return c.json({ ok: true, data: toConnectionView(connection) })
    } finally {
      await release()
    }
  })
  
  developmentDatabaseRoutes.post('/connections/test', async (c) => {
    await enforceWorkBudget(c, 'connections-test')
    const body = await parseBody(c, TestConnectionSchema, CONNECTION_BODY_LIMIT)
    const started = Date.now()
    if (body.type === 'd1') {
      let accountId = body.d1AccountId ?? ''
      let databaseId = body.d1DatabaseId ?? ''
      let apiToken = body.secret ?? ''
      if (body.connectionId) {
        const connection = await requireConnection(c, body.connectionId)
        if (connection.type !== 'd1') throw ApiError.badRequest('The saved connection is not a D1 connection')
        accountId ||= connection.d1AccountId
        databaseId ||= connection.d1DatabaseId
        if (!apiToken) apiToken = await openConnectionSecret(c.env, connection.id, connection.secretCiphertext)
      }
      try {
        // Connection tests are user-initiated and must not hang until the Worker is killed.
        await executeD1Query({ accountId, databaseId, apiToken, sql: 'SELECT 1', signal: AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS) })
        return c.json({ ok: true, data: { ok: true, latencyMs: Date.now() - started } })
      } catch (error) {
        queryFailure(failureFromError(error, [apiToken]))
      }
    }
    let url = body.tursoUrl ?? ''
    let token = body.secret ?? ''
    if (body.connectionId) {
      const connection = await requireConnection(c, body.connectionId)
      if (connection.type !== 'turso') throw ApiError.badRequest('The saved connection is not a Turso connection')
      url ||= connection.tursoUrl
      if (!token) token = await openConnectionSecret(c.env, connection.id, connection.secretCiphertext)
    }
    try {
      assertTursoUrl(url)
      await executeTursoQuery({ url, token, sql: 'SELECT 1', signal: AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS) })
      return c.json({ ok: true, data: { ok: true, latencyMs: Date.now() - started } })
    } catch (error) {
      queryFailure(failureFromError(error, [token]))
    }
  })
  
  developmentDatabaseRoutes.patch('/connections/:id', async (c) => {
    await enforceWorkBudget(c, 'connections')
    const id = pathId(c)
    const body = await parseBody(c, UpdateConnectionSchema, CONNECTION_BODY_LIMIT)
    const existing = await requireConnection(c, id)
    const patch: ConnectionPatch = {}
    if (body.name !== undefined) patch.name = body.name
    if (existing.type === 'd1') {
      if (body.d1AccountId !== undefined) patch.d1AccountId = body.d1AccountId
      if (body.d1DatabaseId !== undefined) patch.d1DatabaseId = body.d1DatabaseId
      if (body.d1DatabaseName !== undefined) patch.d1DatabaseName = body.d1DatabaseName
    } else {
      if (body.tursoUrl !== undefined) {
        try {
          assertTursoUrl(body.tursoUrl)
        } catch (error) {
          throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso URL is not valid')
        }
        patch.tursoUrl = body.tursoUrl
      }
    }
    if (body.secret !== undefined) {
      if (body.secret === '') {
        patch.secretCiphertext = ''
      } else {
        const secret = body.secret.trim()
        if (!secret) throw ApiError.badRequest('The credential cannot be blank')
        patch.secretCiphertext = await sealConnectionSecret(c.env, existing.id, secret)
      }
    }
    if (Object.keys(patch).length > 0) {
      await updateConnection(c.env.DB, userIdOf(c), id, patch, Date.now())
    }
    const connection = await requireConnection(c, id)
    return c.json({ ok: true, data: toConnectionView(connection) })
  })
  
  developmentDatabaseRoutes.delete('/connections/:id', async (c) => {
    await enforceWorkBudget(c, 'connections')
    const id = pathId(c)
    const deleted = await deleteConnection(c.env.DB, userIdOf(c), id)
    if (!deleted) throw ApiError.notFound('Database connection not found')
    return c.json({ ok: true, data: { deleted: true } })
  })
  
  developmentDatabaseRoutes.put('/connections/order', async (c) => {
    await enforceWorkBudget(c, 'connections')
    const userId = userIdOf(c)
    const body = await parseBody(c, ConnectionOrderSchema, CONNECTION_BODY_LIMIT)
    if (new Set(body.ids).size !== body.ids.length) {
      throw ApiError.badRequest('Connection ids must be unique')
    }
    const missing = await findMissingConnectionIds(c.env.DB, userId, body.ids)
    if (missing.length > 0) {
      throw ApiError.badRequest('Some connections do not exist', { missing })
    }
    await updateConnectionOrder(c.env.DB, userId, body.ids)
    return c.json({ ok: true, data: { updated: true } })
  })
  
  developmentDatabaseRoutes.patch('/connections/:id/flags', async (c) => {
    await enforceWorkBudget(c, 'connections')
    const id = pathId(c)
    const body = await parseBody(c, ConnectionFlagsSchema, CONNECTION_BODY_LIMIT)
    await requireConnection(c, id)
    if (body.isFavorite !== undefined || body.isPinned !== undefined) {
      await updateConnectionFlags(c.env.DB, userIdOf(c), id, {
        ...(body.isFavorite !== undefined ? { isFavorite: body.isFavorite } : {}),
        ...(body.isPinned !== undefined ? { isPinned: body.isPinned } : {}),
      }, Date.now())
    }
    if (body.readOnly !== undefined || body.production !== undefined) {
      await saveConnectionGuard(
        c.env.DB,
        userIdOf(c),
        id,
        {
          ...(body.readOnly !== undefined ? { readOnly: body.readOnly } : {}),
          ...(body.production !== undefined ? { production: body.production } : {}),
          ...(body.readOnly === true ? { unlockedUntil: 0 } : {}),
        },
        Date.now(),
      )
    }
    const connection = await requireConnection(c, id)
    return c.json({ ok: true, data: toConnectionView(connection) })
  })
  
  developmentDatabaseRoutes.post('/connections/:id/unlock', async (c) => {
    await enforceWorkBudget(c, 'connections')
    const id = pathId(c)
    const body = await parseBody(c, ConnectionUnlockSchema, CONNECTION_BODY_LIMIT)
    await requireConnection(c, id)
    const minutes = body.minutes
    await saveConnectionGuard(
      c.env.DB,
      userIdOf(c),
      id,
      { unlockedUntil: minutes > 0 ? Date.now() + minutes * 60_000 : 0 },
      Date.now(),
    )
    const connection = await requireConnection(c, id)
    return c.json({ ok: true, data: toConnectionView(connection) })
  })
  
  developmentDatabaseRoutes.post('/d1/databases', async (c) => {
    await enforceWorkBudget(c, 'connections-test')
    const body = await parseBody(c, D1DatabasesSchema, CONNECTION_BODY_LIMIT)
    let accountId: string
    let apiToken: string
    if (body.connectionId) {
      const connection = await requireConnection(c, body.connectionId)
      if (connection.type !== 'd1') {
        throw ApiError.badRequest('The saved connection is not a D1 connection')
      }
      accountId = connection.d1AccountId
      apiToken = await openConnectionSecret(c.env, connection.id, connection.secretCiphertext)
    } else {
      accountId = body.accountId ?? ''
      apiToken = body.apiToken ?? ''
      if (!accountId || !apiToken) {
        throw ApiError.badRequest('Provide connectionId or accountId with apiToken')
      }
    }
    try {
      const databases = await listD1Databases({ accountId, apiToken })
      return c.json({ ok: true, data: { databases } })
    } catch (error) {
      queryFailure(failureFromError(error, [apiToken]))
    }
  })
}
