import { publicationUrlPath } from '@shared/scriptshub/path'
import type { Env } from '../env'
import { ShortlinksStore } from '../tools/shortlinks'

async function linkId(env: Env, userId: string, slug: string | null): Promise<number | null> {
  if (!slug) return null
  return new ShortlinksStore(env.DB, userId).findLinkIdBySlug(slug)
}

export async function createScriptsHubShortlink(
  env: Env,
  userId: string,
  origin: string,
  path: string,
): Promise<string> {
  const link = await new ShortlinksStore(env.DB, userId).createLink({
    url: new URL(publicationUrlPath(path), origin).toString(),
    label: path,
    allow_duplicate: true,
    created_via: 'scriptshub',
  })
  const slug = link.slugs.find((entry) => entry.is_primary)?.slug ?? link.slugs[0]?.slug
  if (!slug) throw new Error('The short link answered without a slug')
  return slug
}

export async function updateScriptsHubShortlink(
  env: Env,
  userId: string,
  slug: string | null,
  origin: string,
  path: string,
): Promise<void> {
  const id = await linkId(env, userId, slug)
  if (id === null) return
  await new ShortlinksStore(env.DB, userId).updateLink(id, {
    url: new URL(publicationUrlPath(path), origin).toString(),
    label: path,
  })
}

export async function enableScriptsHubShortlink(env: Env, userId: string, slug: string | null): Promise<void> {
  const id = await linkId(env, userId, slug)
  if (id === null) return
  await new ShortlinksStore(env.DB, userId).setLinkLifecycle(id, 'active')
}

export async function disableScriptsHubShortlink(env: Env, userId: string, slug: string | null): Promise<void> {
  const id = await linkId(env, userId, slug)
  if (id === null) return
  await new ShortlinksStore(env.DB, userId).setLinkLifecycle(id, 'disabled')
}
