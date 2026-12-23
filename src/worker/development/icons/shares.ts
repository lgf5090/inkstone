import type { D1Database } from '@cloudflare/workers-types'
import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { sha256Hex, toBase64 } from '../../lib/encoding'
import { getIconObject } from './r2'

export interface IconShareSummary {
  id: string
  collectionId: string
  collectionName: string
  passwordProtected: boolean
  allowDownload: boolean
  expiresAt: number | null
  views: number
  createdAt: number
}

function randomToken(): string {
  const bytes = new Uint8Array(18)
  crypto.getRandomValues(bytes)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function randomSalt(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export async function createCollectionShare(db: D1Database, userId: string, collectionId: string, input: { password?: string; expiresAt?: number | null; allowDownload?: boolean }): Promise<{ share: IconShareSummary; token: string }> {
  const collection = await db.prepare(`SELECT id, name FROM development_icons_collections WHERE user_id = ?1 AND id = ?2`).bind(userId, collectionId).first<{ id: string; name: string }>()
  if (!collection) throw ApiError.notFound('The collection was not found')
  const token = randomToken()
  const id = newId()
  const now = Date.now()
  const password = input.password?.trim() ?? ''
  const salt = password ? randomSalt() : null
  const passwordHash = password && salt ? await sha256Hex(`${salt}:${password}`) : null
  const expiresAt = typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) ? Math.max(now + 60_000, Math.min(now + 365 * 24 * 60 * 60 * 1000, input.expiresAt)) : null
  await db.prepare(
    `INSERT INTO development_icons_shares (user_id, id, token_hash, collection_id, password_hash, password_salt, allow_download, expires_at, views, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)`,
  ).bind(userId, id, await sha256Hex(token), collectionId, passwordHash, salt, input.allowDownload === false ? 0 : 1, expiresAt, now).run()
  return {
    token,
    share: { id, collectionId, collectionName: collection.name, passwordProtected: Boolean(passwordHash), allowDownload: input.allowDownload !== false, expiresAt, views: 0, createdAt: now },
  }
}

export async function listCollectionShares(db: D1Database, userId: string): Promise<IconShareSummary[]> {
  const { results } = await db.prepare(
    `SELECT s.id, s.collection_id, c.name AS collection_name, s.password_hash, s.allow_download, s.expires_at, s.views, s.created_at
       FROM development_icons_shares s
       LEFT JOIN development_icons_collections c ON c.user_id = s.user_id AND c.id = s.collection_id
      WHERE s.user_id = ?1 ORDER BY s.created_at DESC, s.id DESC`,
  ).bind(userId).all<{ id: string; collection_id: string; collection_name: string | null; password_hash: string | null; allow_download: number; expires_at: number | null; views: number; created_at: number }>()
  return results.map((row) => ({
    id: row.id,
    collectionId: row.collection_id,
    collectionName: row.collection_name ?? row.collection_id,
    passwordProtected: Boolean(row.password_hash),
    allowDownload: row.allow_download === 1,
    expiresAt: row.expires_at,
    views: row.views,
    createdAt: row.created_at,
  }))
}

export async function deleteCollectionShare(db: D1Database, userId: string, id: string): Promise<void> {
  const result = await db.prepare(`DELETE FROM development_icons_shares WHERE user_id = ?1 AND id = ?2`).bind(userId, id).run()
  if (!result.meta.changes) throw ApiError.notFound('The share was not found')
}

export interface ResolvedShare {
  share: { id: string; collectionName: string; description: string; allowDownload: boolean; expiresAt: number | null; views: number }
  items: { id: string; name: string; format: string; bytes: number; width: number | null; height: number | null; license: string; author: string; dataUrl: string; svg: string }[]
}

export async function resolveShare(env: Env, token: string, password: string | undefined, query: string | undefined): Promise<ResolvedShare> {
  const tokenHash = await sha256Hex(token)
  const share = await env.DB.prepare(
    `SELECT s.id, s.user_id, s.collection_id, s.password_hash, s.password_salt, s.allow_download, s.expires_at, s.views,
            c.name AS collection_name, c.description AS collection_description
       FROM development_icons_shares s
       LEFT JOIN development_icons_collections c ON c.user_id = s.user_id AND c.id = s.collection_id
      WHERE s.token_hash = ?1`,
  ).bind(tokenHash).first<{ id: string; user_id: string; collection_id: string; password_hash: string | null; password_salt: string | null; allow_download: number; expires_at: number | null; views: number; collection_name: string | null; collection_description: string | null }>()
  if (!share) throw ApiError.notFound('The share link was not found')
  if (share.expires_at && share.expires_at < Date.now()) throw new ApiError(410, 'icons_share_expired', 'The share link has expired')
  if (share.password_hash) {
    const supplied = password?.trim() ?? ''
    if (!supplied) throw new ApiError(401, 'icons_share_password_required', 'This share requires a password')
    const digest = await sha256Hex(`${share.password_salt ?? ''}:${supplied}`)
    if (digest !== share.password_hash) throw new ApiError(403, 'icons_share_password_invalid', 'The share password is not correct')
  }
  await env.DB.prepare(`UPDATE development_icons_shares SET views = views + 1 WHERE user_id = ?1 AND id = ?2`).bind(share.user_id, share.id).run()
  const search = (query ?? '').trim().slice(0, 80)
  const { results } = await env.DB.prepare(
    `SELECT id, name, format, mime, bytes, width, height, r2_key, license, author
       FROM development_icons_assets
      WHERE user_id = ?1 AND collection_id = ?2 AND deleted_at IS NULL
        AND (?3 = '' OR name LIKE ?4 ESCAPE '\\')
      ORDER BY name_key, id LIMIT 500`,
  ).bind(share.user_id, share.collection_id, search, `%${search.replace(/[\\%_]/g, (value) => `\\${value}`)}%`).all<{ id: string; name: string; format: string; mime: string; bytes: number; width: number | null; height: number | null; r2_key: string; license: string; author: string }>()
  const items: ResolvedShare['items'] = []
  for (const row of results) {
    const object = await getIconObject(env, row.r2_key)
    if (!object) continue
    const bytes = new Uint8Array(await object.arrayBuffer())
    const svg = row.format === 'svg' ? new TextDecoder().decode(bytes) : ''
    items.push({
      id: row.id,
      name: row.name,
      format: row.format,
      bytes: row.bytes,
      width: row.width,
      height: row.height,
      license: row.license ?? '',
      author: row.author ?? '',
      dataUrl: `data:${row.mime};base64,${toBase64(bytes)}`,
      svg,
    })
  }
  return {
    share: {
      id: share.id,
      collectionName: share.collection_name ?? share.collection_id,
      description: share.collection_description ?? '',
      allowDownload: share.allow_download === 1,
      expiresAt: share.expires_at,
      views: share.views + 1,
    },
    items,
  }
}

export function renderSharePasswordHtml(): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex,nofollow" /><title>Password required</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a}form{display:flex;gap:8px;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#fff}input{padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px}button{padding:8px 12px;border:1px solid #cbd5e1;border-radius:8px;background:transparent}</style></head>
<body><form method="get"><input type="password" name="password" placeholder="Password" aria-label="Password" autofocus /><button type="submit">Open</button></form></body></html>`
}

export function renderShareHtml(resolved: ResolvedShare, passwordField: string, query: string): string {
  const { share, items } = resolved
  const cards = items.map((item) => `
    <article class="card" data-name="${escapeHtml(item.name.toLowerCase())}">
      <div class="preview"><img src="${item.dataUrl}" alt="${escapeHtml(item.name)}" loading="lazy" /></div>
      <div class="meta"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.format.toUpperCase())} · ${item.width ?? '—'}×${item.height ?? '—'}${item.license ? ` · ${escapeHtml(item.license)}` : ''}${item.author ? ` · ${escapeHtml(item.author)}` : ''}</span></div>
      <div class="actions">
        ${item.svg ? `<button type="button" class="copy" data-copy="${escapeHtml(item.svg)}">Copy SVG</button>` : ''}
        ${share.allowDownload ? `<a href="${item.dataUrl}" download="${escapeHtml(item.name)}.${escapeHtml(item.format)}">Download</a>` : ''}
      </div>
    </article>`).join('')
  const passwordForm = passwordField === '1'
    ? `<form class="bar" method="get"><input type="password" name="password" placeholder="Password" aria-label="Password" /><button type="submit">Open</button></form>`
    : ''
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex,nofollow" />
<title>${escapeHtml(share.collectionName)} · Icon share</title>
<style>
:root{color-scheme:light dark;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
body{margin:0;padding:24px;background:#f8fafc;color:#0f172a}
header{max-width:1200px;margin:0 auto 20px}
h1{font-size:22px;margin:0 0 6px}
p{margin:0;color:#64748b}
.bar{display:flex;gap:8px;margin-top:12px;max-width:1200px}
.bar input{flex:1;max-width:320px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;background:transparent;color:inherit}
.bar button,.copy,.actions a{cursor:pointer;border:1px solid #cbd5e1;border-radius:8px;padding:6px 10px;background:transparent;color:inherit;text-decoration:none;font-size:12px}
.grid{max-width:1200px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}
.card{background:Canvas;border:1px solid #e2e8f0;border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:10px}
.preview{height:104px;display:flex;align-items:center;justify-content:center;background:repeating-conic-gradient(#f1f5f9 0 25%,transparent 0 50%) 0 0/16px 16px;border-radius:8px}
.preview img{max-width:72px;max-height:72px}
.meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.meta strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
.meta span{font-size:11px;color:#64748b}
.actions{display:flex;gap:6px;flex-wrap:wrap}
@media (prefers-color-scheme:dark){body{background:#0f172a;color:#e2e8f0}.card{background:#111827;border-color:#1f2937}.preview{background:repeating-conic-gradient(#1f2937 0 25%,transparent 0 50%) 0 0/16px 16px}}
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(share.collectionName)}</h1>
  <p>${escapeHtml(share.description)} · ${items.length} icons · ${share.views} views</p>
  ${passwordForm}
  ${passwordField === '1' ? '' : `<form class="bar" method="get"><input type="search" name="q" value="${escapeHtml(query)}" placeholder="Search icons" aria-label="Search icons" /><button type="submit">Search</button></form>`}
</header>
<main class="grid">${cards}</main>
<script>
document.querySelectorAll('.copy').forEach(function(button){button.addEventListener('click',function(){var text=button.getAttribute('data-copy')||'';if(navigator.clipboard){navigator.clipboard.writeText(text).then(function(){button.textContent='Copied';setTimeout(function(){button.textContent='Copy SVG'},1200)})}})}) 
</script>
</body>
</html>`
}