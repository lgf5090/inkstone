import { Hono } from 'hono'

import type { AppBindings } from '../env'
import { requireAuth } from '../middleware/auth'
import { registerGithubAccountRoutes } from './development-github-accounts'
import { registerGithubDiscoveryRoutes } from './development-github-discovery'
import { registerGithubExportRoutes } from './development-github-export-routes'
import { registerGithubGistRoutes } from './development-github-gists'
import { registerGithubRepoRoutes } from './development-github-repos'
import { registerGithubStoreRoutes } from './development-github-store'

export const developmentGithubRoutes = new Hono<AppBindings>()

developmentGithubRoutes.use('*', requireAuth)

registerGithubRepoRoutes(developmentGithubRoutes)
registerGithubGistRoutes(developmentGithubRoutes)
registerGithubAccountRoutes(developmentGithubRoutes)
registerGithubDiscoveryRoutes(developmentGithubRoutes)
registerGithubStoreRoutes(developmentGithubRoutes)
registerGithubExportRoutes(developmentGithubRoutes)