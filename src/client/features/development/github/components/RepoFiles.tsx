import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, ChevronDown, ChevronRight, Copy, Download, ExternalLink, FileCode, FileText, Folder, FolderOpen } from 'lucide-react'
import type { GithubRepo, GithubRepoFile, GithubRepoTree } from '@shared/development/github/types'
import { t } from '../../../../lib/i18n'
import { copyText } from '../../../../lib/clipboard'
import { Button, IconButton, Spinner } from '../../../../components/primitives'
import { useUi } from '../../../../store/ui'
import { githubApi } from '../api'
import { buildGithubFileTree, isImageFilename, languageFromFilename, type GithubFileTreeNode } from '../lib/file-tree'
import { formatFileSize } from '../lib/format'
import { GistCode } from './GistCode'

function TreeBranch({ nodes, depth, selectedPath, onSelect }: { nodes: GithubFileTreeNode[]; depth: number; selectedPath: string; onSelect: (path: string) => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  return (
    <ul className={depth > 0 ? 'ml-2 border-l border-[var(--border-subtle)] pl-1.5' : ''}>
      {nodes.map((node) => node.type === 'dir' ? (
        <li key={node.path}>
          <button
            type="button"
            className="flex min-h-9 w-full items-center gap-1 rounded-[var(--r-sm)] px-1.5 text-left text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] md:min-h-7"
            aria-expanded={Boolean(open[node.path])}
            onClick={() => setOpen((current) => ({ ...current, [node.path]: !current[node.path] }))}
          >
            {open[node.path] ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />}
            {open[node.path] ? <FolderOpen size={12} className="shrink-0 text-[var(--warning)]" /> : <Folder size={12} className="shrink-0 text-[var(--warning)]" />}
            <span className="min-w-0 truncate">{node.name}</span>
          </button>
          {open[node.path] && node.children.length > 0 && <TreeBranch nodes={node.children} depth={depth + 1} selectedPath={selectedPath} onSelect={onSelect} />}
        </li>
      ) : (
        <li key={node.path}>
          <button
            type="button"
            className={`flex min-h-9 w-full items-center gap-1.5 rounded-[var(--r-sm)] px-1.5 text-left text-[length:var(--text-11)] hover:bg-[var(--bg-hover)] md:min-h-7 ${selectedPath === node.path ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)]'}`}
            aria-current={selectedPath === node.path ? 'true' : undefined}
            onClick={() => onSelect(node.path)}
          >
            {isImageFilename(node.name) ? <FileText size={12} className="shrink-0 text-[var(--text-tertiary)]" /> : <FileCode size={12} className="shrink-0 text-[var(--text-tertiary)]" />}
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
            {node.size !== null && <span className="shrink-0 text-[length:var(--text-10)] text-[var(--text-quaternary)]">{formatFileSize(node.size)}</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}

export function RepoFiles({ repo, refName }: { repo: GithubRepo; refName: string }) {
  const toast = useUi((state) => state.toast)
  const [tree, setTree] = useState<GithubRepoTree | null>(null)
  const [treeLoading, setTreeLoading] = useState(true)
  const [treeError, setTreeError] = useState('')
  const [selectedPath, setSelectedPath] = useState('')
  const [file, setFile] = useState<GithubRepoFile | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [fileError, setFileError] = useState('')
  const nodes = useMemo(() => buildGithubFileTree(tree?.entries ?? []), [tree])

  useEffect(() => {
    const controller = new AbortController()
    setTree(null)
    setTreeError('')
    setSelectedPath('')
    setFile(null)
    setTreeLoading(true)
    githubApi.repoTree(repo.fullName, refName, undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setTree(result)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setTreeError(error instanceof Error ? error.message : t('development.github.repos.files_load_failed'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setTreeLoading(false)
      })
    return () => controller.abort()
  }, [repo.fullName, refName])

  useEffect(() => {
    if (!selectedPath) return
    const controller = new AbortController()
    setFile(null)
    setFileError('')
    setFileLoading(true)
    githubApi.repoFile(repo.fullName, refName, selectedPath, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setFile(result)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setFileError(error instanceof Error ? error.message : t('development.github.repos.files_load_failed'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setFileLoading(false)
      })
    return () => controller.abort()
  }, [repo.fullName, refName, selectedPath])

  const copyContent = async () => {
    if (!file?.content) return
    const ok = await copyText(file.content)
    toast({ title: ok ? t('development.github.repos.file_copied') : t('development.github.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }
  const imageUrl = file && file.encoding === 'binary' && isImageFilename(file.name) && selectedPath
    ? `/api/development/github/image?url=${encodeURIComponent(`https://github.com/${repo.fullName}/blob/${encodeURIComponent(refName)}/${selectedPath.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`)}`
    : ''

  if (treeLoading) return <div className="flex items-center justify-center gap-2 p-6 text-[length:var(--text-12)] text-[var(--text-tertiary)]"><Spinner size={14} />{t('development.github.common.loading')}</div>
  if (treeError) return <div className="flex flex-col items-center gap-2 p-6 text-center"><AlertCircle size={20} className="text-[var(--danger)]" /><p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{treeError}</p></div>
  if (!tree || nodes.length === 0) return <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.files_empty')}</p>

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[220px_minmax(0,1fr)]">
      <div className="max-h-80 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 sm:max-h-[480px]">
        <div className="mb-1 flex items-center justify-between px-1.5 text-[length:var(--text-10)] text-[var(--text-quaternary)]">
          <span>{refName}</span>
          <span>{t('development.github.repos.files_count', { count: tree.total })}</span>
        </div>
        {tree.truncated && <p className="mb-1 rounded bg-[color-mix(in_oklab,var(--warning)_10%,transparent)] px-1.5 py-1 text-[length:var(--text-10)] text-[var(--warning)]">{t('development.github.repos.files_truncated')}</p>}
        <TreeBranch nodes={nodes} depth={0} selectedPath={selectedPath} onSelect={setSelectedPath} />
      </div>
      <div className="min-w-0 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        {!selectedPath ? <p className="p-6 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.files_select_hint')}</p> : fileLoading ? <div className="flex items-center justify-center gap-2 p-6 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><Spinner size={13} />{t('development.github.common.loading')}</div> : fileError ? <div className="flex flex-col items-center gap-2 p-6 text-center"><AlertCircle size={18} className="text-[var(--danger)]" /><p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{fileError}</p></div> : file ? <>
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] font-medium" title={file.path}>{file.path}</span>
            <span className="shrink-0 text-[length:var(--text-10)] text-[var(--text-quaternary)]">{formatFileSize(file.size)}</span>
            {file.content !== null && <IconButton label={t('development.github.repos.file_copy')} size="sm" onClick={() => void copyContent()}><Copy size={11} /></IconButton>}
            {file.htmlUrl && <a href={file.htmlUrl} target="_blank" rel="noopener noreferrer" title={t('development.github.repos.file_open_github')} aria-label={t('development.github.repos.file_open_github')} className="inline-flex size-11 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] md:size-6"><ExternalLink size={11} /></a>}
            {file.downloadUrl && <a href={file.downloadUrl} target="_blank" rel="noopener noreferrer" title={t('development.github.repos.file_download')} aria-label={t('development.github.repos.file_download')} className="inline-flex size-11 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] md:size-6"><Download size={11} /></a>}
          </div>
          {file.encoding === 'utf8' && file.content !== null ? (
            <div className="ink-prose"><pre className="max-h-[480px] overflow-auto rounded-b-[var(--r-md)] bg-[var(--bg-inset)] p-3 text-[length:var(--text-11)] leading-relaxed"><GistCode content={file.content} language={languageFromFilename(file.name)} /></pre></div>
          ) : imageUrl ? (
            <div className="flex justify-center p-3"><img src={imageUrl} alt={file.name} className="max-h-96 max-w-full rounded-[var(--r-sm)] border border-[var(--border-subtle)]" loading="lazy" /></div>
          ) : file.encoding === 'too_large' ? (
            <p className="p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.file_too_large')}</p>
          ) : (
            <p className="p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.file_binary')}</p>
          )}
        </> : null}
      </div>
    </div>
  )
}