import { Hono } from 'hono'
import type { AppBindings } from '../env'

export const developmentDatabaseRoutes = new Hono<AppBindings>()
