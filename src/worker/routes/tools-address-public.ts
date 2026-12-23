import { Hono, type Context } from 'hono'
import type { AddressShareSnapshot } from '@shared/tools/address/types'
import { formatDisplayName } from '@shared/tools/address/engine/format'
import type { AppBindings } from '../env'
import { findPublicShare } from '../tools/address/shares'

export const toolsAddressPublicPageRoutes = new Hono<AppBindings>()

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'",
}

interface ShareLabels {
  title: string
  address: string
  translatedAddressEn: string
  translatedAddressZh: string
  profile: string
  contact: string
  work: string
  name: string
  gender: string
  birthday: string
  phone: string
  email: string
  occupation: string
  company: string
  education: string
  disclaimer: string
  notFound: string
  notFoundBody: string
}

const LABELS: Readonly<Record<'zh' | 'zh-hant' | 'en', ShareLabels>> = {
  zh: {
    title: '地址分享',
    address: '地址',
    translatedAddressEn: '英文地址',
    translatedAddressZh: '中文地址',
    profile: '基本资料',
    contact: '联系方式',
    work: '工作与教育',
    name: '姓名',
    gender: '性别',
    birthday: '生日',
    phone: '电话',
    email: '邮箱',
    occupation: '职业',
    company: '公司',
    education: '教育背景',
    disclaimer: '本页为随机生成的测试数据，不代表真实个人或可收寄地址。',
    notFound: '分享链接不存在',
    notFoundBody: '该链接已过期、被撤销，或从未存在。',
  },
  'zh-hant': {
    title: '地址分享',
    address: '地址',
    translatedAddressEn: '英文地址',
    translatedAddressZh: '中文地址',
    profile: '基本資料',
    contact: '聯絡方式',
    work: '工作與教育',
    name: '姓名',
    gender: '性別',
    birthday: '生日',
    phone: '電話',
    email: '電子郵件',
    occupation: '職業',
    company: '公司',
    education: '教育背景',
    disclaimer: '本頁為隨機產生的測試資料，不代表真實個人或可寄送地址。',
    notFound: '分享連結不存在',
    notFoundBody: '此連結已過期、已被撤銷，或從未存在。',
  },
  en: {
    title: 'Shared address',
    address: 'Address',
    translatedAddressEn: 'English address',
    translatedAddressZh: 'Chinese address',
    profile: 'Profile',
    contact: 'Contact',
    work: 'Work & education',
    name: 'Name',
    gender: 'Gender',
    birthday: 'Birthday',
    phone: 'Phone',
    email: 'Email',
    occupation: 'Occupation',
    company: 'Company',
    education: 'Education',
    disclaimer: 'This page contains randomly generated test data. It does not represent a real person or a deliverable address.',
    notFound: 'Share link not found',
    notFoundBody: 'This link expired, was revoked, or never existed.',
  },
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function pickLocale(header: string | undefined): 'zh' | 'zh-hant' | 'en' {
  if (!header) return 'en'
  const tags = header.toLowerCase().split(',').map((part) => part.split(';')[0].trim())
  for (const tag of tags) {
    if (!tag.startsWith('zh')) continue
    if (tag.includes('hant') || tag.includes('tw') || tag.includes('hk') || tag.includes('mo')) {
      return 'zh-hant'
    }
    return 'zh'
  }
  return 'en'
}

function htmlShell(locale: 'zh' | 'zh-hant' | 'en', title: string, body: string): string {
  const htmlLang = locale === 'zh' ? 'zh-CN' : locale === 'zh-hant' ? 'zh-Hant' : 'en'
  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 16px; font: 14px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: #f7f4ef; color: #2b2926; }
  .wrap { max-width: 720px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
  .card { border: 1px solid #ded8cf; border-radius: 14px; padding: 20px; background: #fffdf9; box-shadow: 0 1px 2px rgb(43 41 38 / 0.04); }
  h1 { margin: 0; font-size: 22px; line-height: 1.3; }
  h2 { margin: 0 0 12px; font-size: 13px; letter-spacing: 0.04em; text-transform: uppercase; color: #8a847b; }
  .muted { color: #7a756d; font-size: 13px; }
  .field { display: grid; grid-template-columns: 132px minmax(0, 1fr); gap: 12px; padding: 6px 0; border-bottom: 1px dashed #ece7df; }
  .field:last-child { border-bottom: 0; }
  .label { color: #8a847b; }
  .value { overflow-wrap: anywhere; white-space: pre-line; }
  .address { font-size: 15px; line-height: 1.7; }
  footer { padding: 4px 4px 24px; color: #8a847b; font-size: 12px; }
  @media (max-width: 520px) { .field { grid-template-columns: 1fr; gap: 2px; } }
  @media (prefers-color-scheme: dark) {
    body { background: #17181a; color: #e8e6e1; }
    .card { background: #1f2124; border-color: #33363b; }
    h2, .muted, .label, footer { color: #9aa0a6; }
    .field { border-bottom-color: #2b2e32; }
  }
</style>
</head>
<body><div class="wrap">${body}</div></body>
</html>`
}

function field(label: string, value: string): string {
  if (!value) return ''
  return `<div class="field"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`
}

function renderShare(snapshot: AddressShareSnapshot, labels: ShareLabels): string {
  return `<header class="card"><h1>${escapeHtml(formatDisplayName(snapshot))}</h1>
    <p class="muted">${escapeHtml(snapshot.countryName)} · ${escapeHtml(snapshot.regionName)} · ${escapeHtml(snapshot.city)}</p></header>
    <section class="card"><h2>${escapeHtml(labels.address)}</h2>
      <div class="address">${escapeHtml(snapshot.fullAddress)}</div>
      ${field(
        labels.translatedAddressEn,
        snapshot.translatedAddress === snapshot.fullAddress ? '' : snapshot.translatedAddress,
      )}
      ${field(labels.translatedAddressZh, snapshot.translatedAddressZh)}
    </section>
    <section class="card"><h2>${escapeHtml(labels.profile)}</h2>
      ${field(labels.name, formatDisplayName(snapshot))}
      ${field(labels.gender, snapshot.gender)}
      ${field(labels.birthday, snapshot.birthday)}
    </section>
    <section class="card"><h2>${escapeHtml(labels.contact)}</h2>
      ${field(labels.phone, snapshot.phone)}
      ${field(labels.email, snapshot.email)}
    </section>
    <section class="card"><h2>${escapeHtml(labels.work)}</h2>
      ${field(labels.occupation, snapshot.occupation)}
      ${field(labels.company, snapshot.companyName)}
      ${field(labels.education, snapshot.educationLevel)}
    </section>
    <footer>${escapeHtml(labels.disclaimer)}</footer>`
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS },
  })
}

toolsAddressPublicPageRoutes.get('/:token', async (c: Context<AppBindings>) => {
  const locale = pickLocale(c.req.header('Accept-Language'))
  const labels = LABELS[locale]
  const token = c.req.param('token') ?? ''
  if (!/^[a-f0-9]{32}$/.test(token)) {
    return htmlResponse(
      htmlShell(
        locale,
        labels.notFound,
        `<section class="card"><h1>${escapeHtml(labels.notFound)}</h1><p class="muted">${escapeHtml(labels.notFoundBody)}</p></section>`,
      ),
      404,
    )
  }
  const shared = await findPublicShare(c.env.DB, token)
  if (!shared) {
    return htmlResponse(
      htmlShell(
        locale,
        labels.notFound,
        `<section class="card"><h1>${escapeHtml(labels.notFound)}</h1><p class="muted">${escapeHtml(labels.notFoundBody)}</p></section>`,
      ),
      404,
    )
  }
  return htmlResponse(htmlShell(locale, labels.title, renderShare(shared.snapshot, labels)))
})
