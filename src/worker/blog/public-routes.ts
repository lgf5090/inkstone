import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { requireBlogProxy } from './guard'
import { blogPublicContentRoutes } from './public-content-routes'
import { blogPublicEngagementRoutes } from './public-engagement-routes'
import { blogPublicResourceRoutes } from './public-resource-routes'

export const blogPublicRoutes = new Hono<AppBindings>()

blogPublicRoutes.use('*', requireBlogProxy)
blogPublicRoutes.route('/', blogPublicContentRoutes)
blogPublicRoutes.route('/', blogPublicEngagementRoutes)
blogPublicRoutes.route('/', blogPublicResourceRoutes)
