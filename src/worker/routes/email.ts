import { Hono } from 'hono'


import type { AppBindings } from '../env'
import { registerEmailAccountRoutes } from './email-route-accounts'
import { registerEmailContentRoutes } from './email-route-content'
import { registerEmailMailboxRoutes } from './email-route-mailbox'

import { requireAuth, requireOwner } from '../middleware/auth'

export const emailRoutes = new Hono<AppBindings>()

emailRoutes.use('*', requireAuth)

emailRoutes.use('*', requireOwner)

registerEmailAccountRoutes(emailRoutes)
registerEmailMailboxRoutes(emailRoutes)
registerEmailContentRoutes(emailRoutes)
