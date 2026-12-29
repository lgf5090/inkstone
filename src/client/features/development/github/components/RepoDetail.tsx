import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Calendar, CircleDot, Code2, Copy, Download, Edit3, ExternalLink, FileText, Folder, GitBranch, GitPullRequest, Globe, Heart, History, MoreHorizontal, Package, PackagePlus, Save, Scale, Sparkles, Star, Tag as TagIcon, Terminal, User } from 'lucide-react'
import type { GithubMirrorSource, GithubRelease, GithubReleaseAsset, GithubRepo, GithubWarningSource } from '@shared/development/github/types'
import { assetPlatform } from '@shared/development/github/platforms'
import { t, type MessageKey } from '../../../../lib/i18n'
import { navigateToPath } from '../../../../lib/app-history'
import { useAssistant } from "@/features/chat/assistant-store"
import { copyText } from '../../../../lib/clipboard'
import { Button, IconButton, Spinner, buttonClass } from '../../../../components/primitives'
import { Textarea } from '../../../../components/form'
import { Empty } from '../../../../components/feedback'
import { Menu, type MenuItem } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { useRepoDetail } from '../cache'
import { useGithubStore } from '../store'
import { buildTrackedApp } from '../lib/apps'
import { buildMirrorDownloadUrl, formatNumber, formatDate, formatFileSize } from '../lib/format'
import { detectDevicePlatform } from '../lib/device'
import { computeRepoHealth } from '../lib/health'
import { getLanguageColor } from '../lib/languages'
import { renderGithubReadme } from '../lib/readme'
import { ReadmeBody } from './ReadmeBody'
import { attachReadmeImageFallback } from '../lib/readme-images'
import { GithubAvatar } from './GithubAvatar'
import { TrackAppDialog, type TrackAppValues } from './TrackAppDialog'
import { DeveloperDialog } from './DeveloperDialog'
import { RepoFiles } from './RepoFiles'
import { platformLabel } from './StoreSidebar'

const README_RENDER_MAX_CHARS = 600_000
const LANGUAGE_LEGEND_LIMIT = 6
const RELEASE_BODY_PREVIEW_CHARS = 400
const RELEASE_BODY_RENDER_MAX_CHARS = 100_000
const OVERVIEW_PARTS = ['readme', 'languages', 'releases'] as const
const META_PARTS = ['branches', 'tags', 'commits'] as const
const ACTIVITY_PARTS = ['issues', 'pulls'] as const
const BRANCH_CHIP_LIMIT = 24
const TAG_CHIP_LIMIT = 24

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2 py-1.5">
      <span className="shrink-0 text-[var(--text-tertiary)]">{icon}</span>
      <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{label}</span>
      <span className="ml-auto min-w-0 truncate text-[length:var(--text-11)] font-medium" title={value}>{value}</span>
    </div>
  )
}

const WARNING_LABEL_KEYS: Record<GithubWarningSource, MessageKey> = {
  branches: 'development.github.repos.warning_branches',
  tags: 'development.github.repos.warning_tags',
  languages: 'development.github.repos.warning_languages',
  releases: 'development.github.repos.warning_releases',
  readme: 'development.github.repos.warning_readme',
  commits: 'development.github.repos.warning_commits',
  issues: 'development.github.repos.warning_issues',
  pulls: 'development.github.repos.warning_pulls',
}

function ReleaseMenu({ releases, index, onChange }: { releases: GithubRelease[]; index: number; onChange: (index: number) => void }) {
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const current = releases[index]
  const items: MenuItem[] = releases.map((release, releaseIndex) => ({
    id: String(release.id),
    label: `${release.tagName}${release.isLatest ? ` · ${t('development.github.repos.latest')}` : ''}${release.isPrerelease ? ` · ${t('development.github.repos.prerelease')}` : ''}`,
    checked: releaseIndex === index,
    onSelect: () => onChange(releaseIndex),
  }))
  return (
    <>
      <Button ref={anchor} variant="secondary" size="sm" className="w-full justify-between" onClick={() => setOpen(true)}>
        <span className="truncate">{current ? current.tagName : t('development.github.repos.no_release')}</span>
        {current && <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.github.repos.asset_count', { count: current.assets.length })}</span>}
      </Button>
      <Menu anchor={anchor} open={open} onClose={() => setOpen(false)} items={items} align="start" width={260} label={t('development.github.repos.release_select')} />
    </>
  )
}

function AssetPicker({ assets, value, onChange, mirrorBase }: { assets: GithubReleaseAsset[]; value: string; onChange: (value: string) => void; mirrorBase: string }) {
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const toast = useUi((state) => state.toast)
  const current = assets.find((asset) => asset.name === value) ?? null
  const mirrorUrl = current ? buildMirrorDownloadUrl(mirrorBase, current.downloadUrl) : ''
  const items: MenuItem[] = assets.map((asset) => ({
    id: String(asset.id),
    label: `${asset.name} · ${formatFileSize(asset.size)}`,
    checked: asset.name === value,
    onSelect: () => onChange(asset.name),
  }))
  const copy = async () => {
    if (!mirrorUrl) return
    if (await copyText(mirrorUrl)) toast({ title: t('development.github.repos.mirror_url_copied'), tone: 'success' })
    else toast({ title: t('development.github.common.copy_failed'), tone: 'danger' })
  }
  return (
    <div className="space-y-1.5">
      <Button ref={anchor} variant="secondary" size="sm" className="w-full justify-between" onClick={() => setOpen(true)}>
        <span className="truncate">{value || t('development.github.repos.asset_placeholder')}</span>
        <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{assets.length}</span>
      </Button>
      <Menu anchor={anchor} open={open} onClose={() => setOpen(false)} items={items} searchable align="start" width={320} label={t('development.github.repos.asset_select')} />
      {current && mirrorUrl && (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="secondary" size="sm" className="min-h-11 md:min-h-7" onClick={() => void copy()}><Copy size={12} />{t('development.github.repos.copy_mirror_url')}</Button>
            <a href={mirrorUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] px-2 text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] md:min-h-7"><Download size={12} />{t(mirrorBase ? 'development.github.repos.download_via_mirror' : 'development.github.repos.download_direct')}</a>
          </div>
          <div className="break-all text-[length:var(--text-11)] text-[var(--text-quaternary)]" title={mirrorUrl}>{t(mirrorBase ? 'development.github.repos.mirror_url' : 'development.github.mirrors.direct')}: {mirrorUrl}</div>
          {current.digest
            ? <div className="break-all text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.asset_digest')}: {current.digest}</div>
            : <div className="text-[length:var(--text-11)] text-[var(--warning)]">{t('development.github.repos.asset_digest_missing')}</div>}
        </>
      )}
    </div>
  )
}

export function RepoDetail({ repo, mirror, notes, favorited = false, onToggleFavorite, onUpdateNotes, onOpenRepo }: { repo: GithubRepo | null; mirror: GithubMirrorSource | undefined; notes: string; favorited?: boolean; onToggleFavorite?: (repo: GithubRepo) => void; onUpdateNotes?: (notes: string) => void; onOpenRepo?: (repo: GithubRepo) => void }) {
  const overview = useRepoDetail(repo?.fullName ?? null, repo?.defaultBranch, OVERVIEW_PARTS)
  const health = useMemo(() => (repo ? computeRepoHealth(repo) : null), [repo])
  const [metaRequested, setMetaRequested] = useState(false)
  const meta = useRepoDetail(metaRequested ? repo?.fullName ?? null : null, repo?.defaultBranch, META_PARTS)
  const [activityRequested, setActivityRequested] = useState(false)
  const activity = useRepoDetail(activityRequested ? repo?.fullName ?? null : null, repo?.defaultBranch, ACTIVITY_PARTS)
  const [releaseIndex, setReleaseIndex] = useState(0)
  const [assetName, setAssetName] = useState('')
  const devicePlatform = useMemo(() => detectDevicePlatform(), [])
  const [editingNotes, setEditingNotes] = useState(false)
  const [notesDraft, setNotesDraft] = useState(notes)
  const [cloneOpen, setCloneOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [trackOpen, setTrackOpen] = useState(false)
  const [developerOpen, setDeveloperOpen] = useState(false)
  const [detailTab, setDetailTab] = useState<'overview' | 'files' | 'issues'>('overview')
  const cloneAnchor = useRef<HTMLButtonElement>(null)
  const moreAnchor = useRef<HTMLButtonElement>(null)
  const toast = useUi((state) => state.toast)
  const upsertApp = useGithubStore((state) => state.upsertApp)
  const checkApps = useGithubStore((state) => state.checkApps)
  const accounts = useGithubStore((state) => state.accounts)

  useEffect(() => setNotesDraft(notes), [notes])
  useEffect(() => {
    setReleaseIndex(0)
    setAssetName('')
    setMetaRequested(false)
    setEditingNotes(false)
    setTrackOpen(false)
    setDeveloperOpen(false)
    setMoreOpen(false)
    setDetailTab('overview')
  }, [repo?.id])

  const detail = useMemo(() => {
    if (!overview.data) return null
    if (!meta.data) return overview.data
    return {
      ...overview.data,
      branchesCount: meta.data.branchesCount,
      branchesTruncated: meta.data.branchesTruncated,
      tagsCount: meta.data.tagsCount,
      tagsTruncated: meta.data.tagsTruncated,
      branchNames: meta.data.branchNames ?? [],
      tagNames: meta.data.tagNames ?? [],
      commits: meta.data.commits ?? [],
      warnings: [...overview.data.warnings, ...meta.data.warnings],
      rateLimited: overview.data.rateLimited || meta.data.rateLimited,
      loaded: [...(overview.data.loaded ?? []), ...(meta.data.loaded ?? [])],
    }
  }, [overview.data, meta.data])
  const releaseTag = detail?.releases[releaseIndex]?.tagName ?? ''
  useEffect(() => {
    const current = detail?.releases[releaseIndex]
    if (!current) return
    const preferred = (devicePlatform ? current.assets.find((asset) => assetPlatform(asset.name) === devicePlatform) : undefined) ?? current.assets[0]
    setAssetName(preferred?.name ?? '')
  }, [releaseTag, devicePlatform, releaseIndex])

  const metaLoaded = Boolean(meta.data?.loaded?.includes('branches')) || (!metaRequested && !overview.data?.loaded)
  const branchNames = detail?.branchNames ?? []
  const tagNames = detail?.tagNames ?? []
  const commits = detail?.commits ?? []
  const loading = overview.loading
  const error = overview.error
  const refetch = () => {
    void overview.refetch()
    if (metaRequested) void meta.refetch()
  }
  useEffect(() => {
    if (!detail) return
    if (releaseIndex >= detail.releases.length) setReleaseIndex(0)
  }, [detail, releaseIndex])

  const activityItems = useMemo(() => {
    if (!activity.data) return []
    const items = [
      ...activity.data.issues.map((item) => ({ ...item, kind: 'issue' as const })),
      ...activity.data.pulls.map((item) => ({ ...item, kind: 'pull' as const })),
    ]
    return items.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)).slice(0, 20)
  }, [activity.data])

  const readmeHtml = useMemo(
    () => detail?.readme && detail.readme.length <= README_RENDER_MAX_CHARS
      ? renderGithubReadme(detail.readme, { fullName: detail.fullName, defaultBranch: detail.defaultBranch }, '')
      : '',
    [detail?.readme, detail?.fullName, detail?.defaultBranch],
  )
  const readmeTooLarge = Boolean(detail?.readme && detail.readme.length > README_RENDER_MAX_CHARS)
  const releaseBody = detail?.releases[releaseIndex]?.body ?? ''
  const releaseBodyTruncated = releaseBody.length > RELEASE_BODY_RENDER_MAX_CHARS
  const releaseBodyHtml = useMemo(
    () => releaseBody && repo
      ? renderGithubReadme(releaseBody.slice(0, RELEASE_BODY_RENDER_MAX_CHARS), { fullName: detail?.fullName ?? repo.fullName, defaultBranch: detail?.defaultBranch ?? repo.defaultBranch }, '')
      : '',
    [releaseBody, detail?.fullName, detail?.defaultBranch, repo],
  )
  const readmeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = readmeRef.current
    if (!node) return
    return attachReadmeImageFallback(node, t('development.github.repos.image_unavailable'))
  }, [readmeHtml])

  if (!repo) return <Empty art="select" title={t('development.github.repos.select_hint')} />
  if (loading) return <div className="flex h-full items-center justify-center gap-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]"><Spinner size={15} />{t('development.github.common.loading')}</div>
  if (error || !detail) return <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"><AlertCircle size={24} className="text-[var(--danger)]" /><p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{error instanceof Error ? error.message : t('development.github.common.load_failed')}</p><Button variant="secondary" size="sm" onClick={() => void refetch()}>{t('development.github.common.retry')}</Button></div>

  const release = detail.releases[releaseIndex]
  const currentAsset = release?.assets.find((asset) => asset.name === assetName) ?? release?.assets[0]
  const mirrorBase = mirror?.url ?? ''
  const mirrorPage = mirrorBase ? buildMirrorDownloadUrl(mirrorBase, repo.url) : ''
  const downloadUrl = currentAsset ? buildMirrorDownloadUrl(mirrorBase, currentAsset.downloadUrl) : ''
  const downloadPlatform = currentAsset ? assetPlatform(currentAsset.name) : null
  const installHint = !currentAsset
    ? t('development.github.store.no_asset_hint')
    : !devicePlatform
      ? t('development.github.store.download_hint_unknown')
      : !downloadPlatform
        ? t('development.github.store.download_hint_unknown_format')
        : downloadPlatform === devicePlatform
          ? t('development.github.store.download_hint_match', { platform: platformLabel(devicePlatform) })
          : t('development.github.store.download_hint_other', { asset: platformLabel(downloadPlatform), device: platformLabel(devicePlatform) })
  const readmeFailed = detail.warnings.some((warning) => warning.source === 'readme')
  const submitTrack = async (values: TrackAppValues): Promise<boolean> => {
    const app = buildTrackedApp(repo, values.platform, values.assetPattern, values.installedTag)
    try {
      await upsertApp(app)
    } catch (error) {
      toast({
        title: t('development.github.apps.save_failed'),
        description: error instanceof Error ? error.message : undefined,
        tone: 'danger',
      })
      return false
    }
    setTrackOpen(false)
    toast({ title: t('development.github.apps.saved', { name: repo.fullName }), tone: 'success' })
    if (accounts.length === 0) return true
    void checkApps([app.id])
      .then((result) => {
        if (result.failed.length > 0) toast({ title: t('development.github.apps.check_failed'), description: result.failed[0]?.message, tone: 'warning' })
      })
      .catch((error) => {
        toast({
          title: t('development.github.apps.check_failed'),
          description: error instanceof Error ? error.message : undefined,
          tone: 'warning',
        })
      })
    return true
  }
  const copyValue = async (value: string, message: string) => {
    const ok = await copyText(value)
    toast({ title: ok ? message : t('development.github.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }
  const startAiSummary = () => {
    const assistant = useAssistant.getState()
    const running = assistant.turn
    if (running && !running.done) {
      toast({ title: t('assistant.edit.busy'), tone: 'warning' })
      return
    }
    assistant.setView('chat')
    assistant.newConversation()
    assistant.seedComposer(t('development.github.repos.ai_prompt', {
      name: repo.fullName,
      url: repo.url,
      description: repo.description ?? '',
      readme: (detail.readme ?? '').slice(0, 2000),
    }))
    navigateToPath('/chat')
  }
  const cloneItems: MenuItem[] = [
    { id: 'https', label: t('development.github.repos.clone_https'), icon: <Copy size={13} />, onSelect: () => void copyValue(`https://github.com/${repo.fullName}.git`, t('development.github.repos.clone_copied')) },
    { id: 'ssh', label: t('development.github.repos.clone_ssh'), icon: <Terminal size={13} />, onSelect: () => void copyValue(`git@github.com:${repo.fullName}.git`, t('development.github.repos.clone_copied')) },
    ...(mirrorPage ? [{ id: 'mirror', label: t('development.github.repos.clone_mirror'), icon: <Globe size={13} />, onSelect: () => void copyValue(mirrorPage, t('development.github.repos.mirror_url_copied')) }] : []),
  ]
  const moreItems: MenuItem[] = [
    ...(onToggleFavorite ? [{ id: 'favorite', label: favorited ? t('development.github.store.unfavorite') : t('development.github.store.favorite'), icon: <Heart size={12} className={favorited ? 'fill-[var(--accent)] text-[var(--accent)]' : ''} />, onSelect: () => onToggleFavorite(repo) }] : []),
    { id: 'developer', label: t('development.github.dev_profile.open'), icon: <User size={12} />, onSelect: () => setDeveloperOpen(true) },
    ...(mirrorPage ? [{ id: 'mirror', label: t('development.github.repos.open_in_mirror'), icon: <Globe size={12} />, onSelect: () => window.open(mirrorPage, '_blank', 'noopener,noreferrer') }] : []),
  ]

  return (
    <div className="gh-detail h-full min-w-0 overflow-y-auto overscroll-contain" data-slot="repo-detail">
      {detail.rateLimited && <div className="flex items-start gap-2 border-b border-[color-mix(in_oklab,var(--warning)_35%,transparent)] bg-[color-mix(in_oklab,var(--warning)_10%,transparent)] p-3 text-[length:var(--text-11)] text-[var(--warning)]"><AlertCircle size={14} className="mt-0.5 shrink-0" /><div><p className="font-medium">{t('development.github.repos.rate_limited_title')}</p><p className="mt-0.5">{t('development.github.repos.rate_limited_hint')}</p></div></div>}
      {!detail.rateLimited && detail.warnings.length > 0 && <div className="flex items-start gap-2 border-b border-[color-mix(in_oklab,var(--warning)_30%,transparent)] p-3 text-[length:var(--text-11)] text-[var(--warning)]"><AlertCircle size={14} className="mt-0.5 shrink-0" /><div><p className="font-medium">{t('development.github.repos.partial_failed')}</p><ul className="mt-0.5 list-inside list-disc">{detail.warnings.map((warning, index) => <li key={`${warning.source}-${index}`}>{t(WARNING_LABEL_KEYS[warning.source])}: {warning.message}</li>)}</ul></div></div>}

      <div className="border-b border-[var(--border-subtle)] p-4">
        <div className="gh-detail-head">
          <div className="flex min-w-0 items-start gap-3">
            <GithubAvatar src={repo.owner.avatarUrl} name={repo.owner.login} size={40} />
            <div className="min-w-0 flex-1">
              <a href={repo.url} target="_blank" rel="noopener noreferrer" className="block min-w-0 truncate text-[length:var(--text-15)] font-semibold hover:text-[var(--accent)] hover:underline" title={repo.fullName}>{repo.owner.login}/<span className="text-[var(--accent)]">{repo.name}</span></a>
              {repo.description && <p className="mt-1.5 break-words text-[length:var(--text-12)] text-[var(--text-secondary)]">{repo.description}</p>}
              {repo.homepage && <a href={repo.homepage} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex max-w-full items-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] hover:underline"><ExternalLink size={11} className="shrink-0" /><span className="min-w-0 truncate">{repo.homepage}</span></a>}
            </div>
          </div>
          <div className="gh-detail-actions">
            {onToggleFavorite && (
              <span className="hidden sm:inline-flex">
                <Button variant="secondary" size="sm" aria-pressed={favorited} onClick={() => onToggleFavorite(repo)}>
                  <Heart size={12} className={favorited ? 'fill-[var(--accent)] text-[var(--accent)]' : ''} />
                  {favorited ? t('development.github.store.unfavorite') : t('development.github.store.favorite')}
                </Button>
              </span>
            )}
            <span className="hidden sm:inline-flex"><Button variant="secondary" size="sm" onClick={() => setDeveloperOpen(true)}><User size={12} />{t('development.github.dev_profile.open')}</Button></span>
            <Button variant="secondary" size="sm" onClick={() => setTrackOpen(true)}><PackagePlus size={12} />{t('development.github.apps.track')}</Button>
            <Button variant="secondary" size="sm" title={t('development.github.repos.ai_summary_hint')} onClick={startAiSummary}><Sparkles size={12} />{t('development.github.repos.ai_summary')}</Button>
            <Button ref={cloneAnchor} variant="secondary" size="sm" onClick={() => setCloneOpen(true)}><Terminal size={12} />{t('development.github.repos.clone')}</Button>
            {mirrorPage && <a href={mirrorPage} target="_blank" rel="noopener noreferrer" className="hidden min-h-11 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] px-2 text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] sm:inline-flex md:min-h-7"><Globe size={12} />{t('development.github.repos.open_in_mirror')}</a>}
            <Button ref={moreAnchor} variant="secondary" size="sm" className="sm:hidden" onClick={() => setMoreOpen(true)}><MoreHorizontal size={13} />{t('common.more_actions')}</Button>
          </div>
        </div>
        <Menu anchor={cloneAnchor} open={cloneOpen} onClose={() => setCloneOpen(false)} items={cloneItems} align="end" width={240} label={t('development.github.repos.clone')} />
        <Menu anchor={moreAnchor} open={moreOpen} onClose={() => setMoreOpen(false)} items={moreItems} align="end" width={220} label={t('common.more_actions')} />
        {repo.topics.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{repo.topics.map((topic) => <span key={topic} className="inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[length:var(--text-11)] font-medium text-[var(--accent-on-soft)]"><TagIcon size={9} />{topic}</span>)}</div>}
        <div className="gh-detail-stats mt-3 grid gap-1.5">
          <Stat icon={<Star size={12} className="text-[var(--warning)]" />} label={t('development.github.repos.stars')} value={formatNumber(repo.stargazersCount)} />
          <Stat icon={<GitBranch size={12} />} label={t('development.github.repos.forks')} value={formatNumber(repo.forksCount)} />
          <Stat icon={<AlertCircle size={12} />} label={t('development.github.repos.issues')} value={formatNumber(repo.openIssuesCount)} />
          <Stat icon={<GitBranch size={12} />} label={t('development.github.repos.branches')} value={metaLoaded ? (detail.branchesTruncated ? t('development.github.repos.branches_truncated', { count: detail.branchesCount }) : String(detail.branchesCount)) : '—'} />
          <Stat icon={<TagIcon size={12} />} label={t('development.github.tags.section')} value={metaLoaded ? (detail.tagsTruncated ? t('development.github.repos.tags_truncated', { count: detail.tagsCount }) : String(detail.tagsCount)) : '—'} />
          <Stat icon={<GitBranch size={12} />} label={t('development.github.repos.default_branch')} value={detail.defaultBranch} />
          {repo.license && <Stat icon={<Scale size={12} />} label={t('development.github.repos.license')} value={repo.license} />}
          <Stat icon={<Code2 size={12} />} label={t('development.github.repos.size')} value={`${formatNumber(repo.size)} KB`} />
          <Stat icon={<Calendar size={12} />} label={t('development.github.repos.created_at_label')} value={formatDate(repo.createdAt)} />
          <Stat icon={<History size={12} />} label={t('development.github.repos.updated_at_label')} value={formatDate(repo.updatedAt)} />
          <Stat icon={<Package size={12} />} label={t('development.github.repos.releases_title')} value={detail.releasesTruncated ? t('development.github.repos.releases_truncated', { count: detail.releases.length }) : String(detail.releases.length)} />
          {repo.language && <Stat icon={<span className="size-2.5 rounded-full" style={{ backgroundColor: getLanguageColor(repo.language) }} />} label={t('development.github.repos.language')} value={repo.language} />}
          {health && <Stat icon={<Sparkles size={12} />} label={t('development.github.repos.health.label')} value={t('development.github.repos.health.badge', { score: health.score })} />}
        </div>
        {!metaLoaded && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {meta.loading
              ? <><Spinner size={13} />{t('development.github.common.loading')}</>
              : <>
                <Button variant="secondary" size="sm" onClick={() => { if (metaRequested) void meta.refetch(); else setMetaRequested(true) }}>
                  {metaRequested ? t('development.github.common.retry') : t('development.github.repos.load_meta')}
                </Button>
                {meta.error && <span role="alert" className="text-[var(--danger)]">{meta.error.message}</span>}
              </>}
          </div>
        )}
        {detail.languages.length > 0 && <div className="mt-3"><div className="mb-1 text-[length:var(--text-11)] font-medium tracking-wide text-[var(--text-quaternary)] uppercase">{t('development.github.repos.language_dist')}</div><div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-inset)]">{detail.languages.map((language) => <div key={language.name} className="h-full" style={{ width: `${language.percentage}%`, backgroundColor: getLanguageColor(language.name) }} title={`${language.name} ${language.percentage}%`} />)}</div><div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">{detail.languages.slice(0, LANGUAGE_LEGEND_LIMIT).map((language) => <span key={language.name} className="inline-flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><span className="size-2 rounded-full" style={{ backgroundColor: getLanguageColor(language.name) }} />{language.name}<span className="font-medium text-[var(--text-secondary)]">{language.percentage}%</span></span>)}</div></div>}
        {metaLoaded && (branchNames.length > 0 || tagNames.length > 0) && <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {branchNames.length > 0 && <div>
            <div className="mb-1 text-[length:var(--text-11)] font-medium tracking-wide text-[var(--text-quaternary)] uppercase">{t('development.github.repos.branches_section', { count: detail.branchesCount })}</div>
            <div className="flex flex-wrap gap-1">
              {branchNames.slice(0, BRANCH_CHIP_LIMIT).map((name) => <Button key={name} variant="secondary" size="sm" className="h-11 gap-1 px-1.5 text-[length:var(--text-11)] md:h-6" onClick={() => void copyValue(name, t('development.github.repos.branch_copied'))}><GitBranch size={10} /><span className="max-w-28 truncate">{name}</span></Button>)}
              {branchNames.length > BRANCH_CHIP_LIMIT && <span className="self-center text-[length:var(--text-11)] text-[var(--text-quaternary)]">+{branchNames.length - BRANCH_CHIP_LIMIT}</span>}
            </div>
          </div>}
          {tagNames.length > 0 && <div>
            <div className="mb-1 text-[length:var(--text-11)] font-medium tracking-wide text-[var(--text-quaternary)] uppercase">{t('development.github.repos.tags_section', { count: detail.tagsCount })}</div>
            <div className="flex flex-wrap gap-1">
              {tagNames.slice(0, TAG_CHIP_LIMIT).map((name) => <Button key={name} variant="secondary" size="sm" className="h-11 gap-1 px-1.5 text-[length:var(--text-11)] md:h-6" onClick={() => void copyValue(name, t('development.github.repos.tag_copied'))}><TagIcon size={10} /><span className="max-w-28 truncate">{name}</span></Button>)}
              {tagNames.length > TAG_CHIP_LIMIT && <span className="self-center text-[length:var(--text-11)] text-[var(--text-quaternary)]">+{tagNames.length - TAG_CHIP_LIMIT}</span>}
            </div>
          </div>}
        </div>}
      </div>

      <div className="flex gap-1 border-b border-[var(--border-subtle)] px-4 py-2" role="tablist" aria-label={repo.fullName}>
        <Button variant={detailTab === 'overview' ? 'secondary' : 'ghost'} size="sm" role="tab" aria-selected={detailTab === 'overview'} onClick={() => setDetailTab('overview')}><Package size={12} />{t('development.github.repos.overview_tab')}</Button>
        <Button variant={detailTab === 'files' ? 'secondary' : 'ghost'} size="sm" role="tab" aria-selected={detailTab === 'files'} onClick={() => setDetailTab('files')}><Folder size={12} />{t('development.github.repos.files_tab')}</Button>
        <Button variant={detailTab === 'issues' ? 'secondary' : 'ghost'} size="sm" role="tab" aria-selected={detailTab === 'issues'} onClick={() => { setDetailTab('issues'); setActivityRequested(true) }}><CircleDot size={12} />{t('development.github.repos.issues_pr_tab')}</Button>
      </div>

      {detailTab === 'issues' ? <div className="p-4">
        <div className="mb-2 flex items-center gap-2">
          <CircleDot size={15} className="text-[var(--text-tertiary)]" />
          <h3 className="text-[length:var(--text-13)] font-semibold">{t('development.github.repos.issues_pr_title')}</h3>
          <a href={`${repo.url}/issues`} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex size-11 items-center justify-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] hover:underline md:size-6"><ExternalLink size={11} /><span className="hidden md:inline">{t('development.github.repos.issues_pr_open')}</span></a>
        </div>
        {activity.loading && !activity.data ? <div className="flex items-center justify-center gap-2 py-6 text-[length:var(--text-12)] text-[var(--text-tertiary)]"><Spinner size={14} />{t('development.github.common.loading')}</div>
          : activity.error && !activity.data ? <div className="flex flex-col items-center gap-2 py-6 text-center"><p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{activity.error instanceof Error ? activity.error.message : t('development.github.common.load_failed')}</p><Button variant="secondary" size="sm" onClick={() => void activity.refetch()}>{t('development.github.common.retry')}</Button></div>
            : activityItems.length === 0 ? <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.issues_pr_empty')}</p>
              : <ul className="divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)]">
                {activityItems.map((item) => (
                  <li key={`${item.kind}-${item.number}`} className="flex items-start gap-2 px-2.5 py-2 text-[length:var(--text-11-5)]">
                    {item.kind === 'pull' ? <GitPullRequest size={13} className="mt-0.5 shrink-0 text-[var(--success)]" /> : <CircleDot size={13} className="mt-0.5 shrink-0 text-[var(--accent)]" />}
                    <div className="min-w-0 flex-1">
                      <a href={item.htmlUrl} target="_blank" rel="noopener noreferrer" className="line-clamp-2 font-medium text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline">{item.title || `#${item.number}`}</a>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[var(--text-tertiary)]">
                        <span>#{item.number}</span>
                        {item.authorLogin && <span>{item.authorLogin}</span>}
                        <span>{t('development.github.repos.issues_updated', { date: formatDate(item.updatedAt) })}</span>
                        {item.labels.slice(0, 3).map((label) => <span key={label.name} className="rounded-full px-1.5 py-0.5 text-[var(--text-10)]" style={{ backgroundColor: `#${label.color}22`, color: `#${label.color}` }}>{label.name}</span>)}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>}
      </div> : detailTab === 'files' ? <div className="p-4">
        <div className="mb-2 flex items-center gap-2"><Folder size={15} className="text-[var(--text-tertiary)]" /><h3 className="text-[length:var(--text-13)] font-semibold">{t('development.github.repos.files_title')}</h3></div>
        <RepoFiles repo={repo} refName={detail.defaultBranch || repo.defaultBranch || 'HEAD'} />
      </div> : <>
      <div className="border-b border-[var(--border-subtle)] p-4">
        <div className="mb-2 flex items-center gap-2"><Package size={15} className="text-[var(--text-tertiary)]" /><h3 className="text-[length:var(--text-13)] font-semibold">{t('development.github.repos.releases_title')}</h3><span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.github.repos.releases_count', { count: detail.releases.length })} · {t('development.github.mirrors.current', { name: mirror?.name ?? '' })}</span></div>
        {detail.releases.length === 0 ? <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{detail.warnings.some((warning) => warning.source === 'releases') ? t('development.github.repos.releases_failed') : t('development.github.repos.no_releases')}</p> : (
          <div className="space-y-2">
            <ReleaseMenu releases={detail.releases} index={releaseIndex} onChange={(index) => { setReleaseIndex(index); setAssetName(detail.releases[index]?.assets[0]?.name ?? '') }} />
            {release && (
              <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                {currentAsset ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      {downloadUrl ? (
                        <a href={downloadUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ size: 'sm', className: 'min-h-11 md:min-h-7' })}>
                          <Download size={12} />
                          {t('development.github.store.download_asset_short', { format: currentAsset.name.includes('.') ? currentAsset.name.slice(currentAsset.name.lastIndexOf('.') + 1).toUpperCase() : '' })}
                        </a>
                      ) : (
                        <Button size="sm" disabled>
                          <Download size={12} />
                          {t('development.github.store.download_asset_short', { format: currentAsset.name.includes('.') ? currentAsset.name.slice(currentAsset.name.lastIndexOf('.') + 1).toUpperCase() : '' })}
                        </Button>
                      )}
                      <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-secondary)]" title={currentAsset.name}>{currentAsset.name}</span>
                      <span className="shrink-0 text-[length:var(--text-10)] tabular-nums text-[var(--text-quaternary)]">{formatFileSize(currentAsset.size)}</span>
                      {downloadPlatform && <span className="shrink-0 rounded-full border border-[var(--border-subtle)] px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-tertiary)]">{platformLabel(downloadPlatform)}</span>}
                    </div>
                    <p className="mt-1 text-[length:var(--text-10)] text-[var(--text-tertiary)]">{installHint}</p>
                    <p className="text-[length:var(--text-10)] text-[var(--text-quaternary)]">{t('development.github.store.download_note')}</p>
                  </>
                ) : <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{installHint}</p>}
              </div>
            )}
            {release && <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5"><div className="flex items-center gap-2 text-[length:var(--text-11)]"><a href={release.htmlUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-[var(--accent)] hover:underline">{release.name || release.tagName}</a><span className="text-[var(--text-tertiary)]">{t('development.github.repos.published_at', { date: formatDate(release.publishedAt) })}</span>{release.assets.length > 0 && <span className="text-[var(--text-quaternary)]">{t('development.github.store.downloads', { count: formatNumber(release.assets.reduce((sum, asset) => sum + asset.downloadCount, 0)) })}</span>}</div>{release.body && (releaseBodyHtml
                  ? <><div className="mt-1.5 max-h-48 overflow-y-auto rounded-[var(--r-sm)] bg-[var(--bg-surface)] p-2"><ReadmeBody html={releaseBodyHtml} className="github-release-body" /></div>{releaseBodyTruncated && <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.release_body_truncated')}</p>}</>
                  : <pre className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-[length:var(--text-11)] text-[var(--text-tertiary)]">{release.body.length > RELEASE_BODY_PREVIEW_CHARS ? `${release.body.slice(0, RELEASE_BODY_PREVIEW_CHARS)}...` : release.body}</pre>)}</div>}
            {release && release.assets.length > 0 ? <AssetPicker assets={release.assets} value={currentAsset?.name ?? ''} onChange={setAssetName} mirrorBase={mirrorBase} /> : <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-3 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.no_assets')}</p>}
            {release && release.assets.length > 0 && <div className="text-[length:var(--text-11)] font-medium tracking-wide text-[var(--text-quaternary)] uppercase">{t('development.github.repos.all_assets', { count: release.assets.length })}</div>}
            {release && release.assets.length > 0 && <ul className="divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)]">{release.assets.map((asset) => { const url = buildMirrorDownloadUrl(mirrorBase, asset.downloadUrl); const platform = assetPlatform(asset.name); return <li key={asset.id} className="flex items-center gap-2 px-2.5 py-1.5 text-[length:var(--text-11)]"><FileText size={11} className="shrink-0 text-[var(--text-tertiary)]" /><Button variant="ghost" size="sm" onClick={() => setAssetName(asset.name)} className="h-auto min-w-0 flex-1 justify-start truncate p-0 text-left text-[length:var(--text-11)] hover:text-[var(--accent)]" title={asset.name}>{asset.name}</Button>{platform && <span className="shrink-0 rounded-full border border-[var(--border-subtle)] px-1.5 py-0.5 text-[var(--text-tertiary)]">{platformLabel(platform)}</span>}<span className="shrink-0 text-[var(--text-quaternary)]" title={t('development.github.store.downloads', { count: formatNumber(asset.downloadCount) })}>{formatNumber(asset.downloadCount)}</span><span className="shrink-0 text-[var(--text-quaternary)]">{formatFileSize(asset.size)}</span><IconButton label={t('development.github.repos.copy_mirror_url')} size="sm" onClick={() => void copyText(url).then((ok) => toast({ title: ok ? t('development.github.repos.mirror_url_copied') : t('development.github.common.copy_failed'), tone: ok ? 'success' : 'danger' }))}><Copy size={11} /></IconButton>{url && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex size-11 shrink-0 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] md:size-6" title={t('development.github.repos.download_via_mirror')}><Download size={11} /></a>}</li> })}</ul>}
          </div>
        )}
      </div>

      {metaLoaded && <div className="border-b border-[var(--border-subtle)] p-4">
        <div className="mb-2 flex items-center gap-2"><History size={15} className="text-[var(--text-tertiary)]" /><h3 className="text-[length:var(--text-13)] font-semibold">{t('development.github.repos.commits_section')}</h3>{commits.length > 0 && <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.github.repos.commits_count', { count: commits.length })}</span>}</div>
        {commits.length === 0 ? <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{detail.warnings.some((warning) => warning.source === 'commits') ? t('development.github.repos.commits_failed') : t('development.github.repos.commits_empty')}</p> : (
          <ul className="divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)]">
            {commits.map((commit) => <li key={commit.sha} className="flex items-center gap-2 px-2.5 py-1.5 text-[length:var(--text-11)]">
              <code className="shrink-0 rounded bg-[var(--bg-inset)] px-1 font-mono text-[var(--text-tertiary)]">{commit.sha.slice(0, 7)}</code>
              <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]" title={commit.message}>{commit.message}</span>
              {commit.author && <span className="hidden shrink-0 text-[var(--text-quaternary)] sm:inline">{commit.author.name}</span>}
              <span className="shrink-0 text-[var(--text-quaternary)]">{formatDate(commit.date)}</span>
              {commit.url && <a href={commit.url} target="_blank" rel="noopener noreferrer" aria-label={t('development.github.repos.open_on_github')} title={t('development.github.repos.open_on_github')} className="inline-flex size-11 shrink-0 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] md:size-6"><ExternalLink size={11} /></a>}
            </li>)}
          </ul>
        )}
      </div>}

      <div className="p-4">
        <div className="mb-2 flex items-center gap-2"><FileText size={15} className="text-[var(--text-tertiary)]" /><h3 className="text-[length:var(--text-13)] font-semibold">{t('development.github.repos.readme')}</h3>{detail.readmeHtmlUrl && <a href={detail.readmeHtmlUrl} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] hover:underline"><ExternalLink size={11} />{t('development.github.repos.view_on_github')}</a>}</div>
        {readmeHtml ? <ReadmeBody html={readmeHtml} contentRef={readmeRef} /> : <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{readmeTooLarge ? t('development.github.repos.readme_too_large') : readmeFailed ? t('development.github.repos.readme_failed') : t('development.github.repos.no_readme')}</p>}
      </div>

      {onUpdateNotes && <div className="border-t border-[var(--border-subtle)] p-4">
        <div className="mb-2 flex items-center gap-2"><FileText size={15} className="text-[var(--text-tertiary)]" /><h3 className="text-[length:var(--text-13)] font-semibold">{t('development.github.repos.notes')}</h3>{!editingNotes && <Button variant="ghost" size="sm" className="ml-auto" onClick={() => { setNotesDraft(notes); setEditingNotes(true) }}><Edit3 size={11} />{t('common.edit')}</Button>}</div>
        {editingNotes ? <div className="space-y-2"><Textarea value={notesDraft} onChange={(event) => setNotesDraft(event.target.value)} placeholder={t('development.github.repos.notes_placeholder')} className="min-h-20 text-[length:var(--text-11)]" autoFocus /><div className="flex justify-end gap-1"><Button variant="secondary" size="sm" onClick={() => setEditingNotes(false)}>{t('common.cancel')}</Button><Button size="sm" onClick={() => { onUpdateNotes(notesDraft); setEditingNotes(false) }}><Save size={11} />{t('common.save')}</Button></div></div> : notes ? <p className="whitespace-pre-wrap text-[length:var(--text-11)] text-[var(--text-secondary)]">{notes}</p> : <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.github.repos.no_notes')}</p>}
      </div>}
      </>}
      <TrackAppDialog open={trackOpen} repo={repo} release={release ?? null} onClose={() => setTrackOpen(false)} onSubmit={submitTrack} />
      <DeveloperDialog open={developerOpen} login={repo.owner.login} onClose={() => setDeveloperOpen(false)} onOpenRepo={(next) => onOpenRepo?.(next)} />
    </div>
  )
}
