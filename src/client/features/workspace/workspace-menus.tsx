
import type { EditorLayout, NoteSummary } from '@shared/types'
import { FileCode, FileDown, FileText, Globe, History, Link as LinkIcon, ListTree, Presentation, Share2, Star, Waypoints } from 'lucide-react'
import { t } from '../../lib/i18n'
import type { MenuItem } from '../../components/overlay'
import { noteLockMenuItems } from "@/features/notes/note-lock-menu"
import { offlineNoteMenuItems } from "@/features/notes/offline-notes"

export interface WorkspaceMenuContext {
  note: NoteSummary
  layout: EditorLayout
  paneActive: boolean
  isMobile: boolean
  unlocked: boolean
  backlinksOpen: boolean
  outlineOpen: boolean
  localGraphOpen: boolean
  onExport: (format: 'md' | 'html' | 'pdf') => void
  onStartPresentation: () => void
  onToggleStar: () => void
  onOpenPanel: (panel: 'versions' | 'share' | 'share-hub') => void
  onToggleBacklinks: () => void
  onToggleLocalGraph: () => void
  onToggleOutline: () => void
  onSetEditorLayout: (layout: EditorLayout) => void
}

export function buildWorkspaceMenus(ctx: WorkspaceMenuContext): {
  exportMenuItems: MenuItem[]
  mobileItems: MenuItem[]
  groupedItems: MenuItem[]
} {
  const { note, layout, paneActive, isMobile, unlocked, backlinksOpen, outlineOpen, localGraphOpen } = ctx
  const mobileItems: MenuItem[] = [
    ...(isMobile ? [
      ...(note.isEncrypted ? [] : [{ id: 'present', label: t("workspace.presentation_mode"), icon: <Presentation size={13}/>, onSelect: ctx.onStartPresentation }]),
      { id: 'star', label: note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites"), checked: note.isStarred, onSelect: ctx.onToggleStar },
      ...(note.isEncrypted ? [] : [
        { id: 'backlinks', label: t("common.backlinks"), checked: backlinksOpen, onSelect: ctx.onToggleBacklinks },
        { id: 'local-graph', label: t("graph.local_graph"), checked: localGraphOpen, onSelect: ctx.onToggleLocalGraph },
      ]),
    ] : []),
    ...(note.isEncrypted ? [] : [{
      id: 'versions',
      label: t("common.version_history"),
      icon: <History size={13}/>,
      onSelect: () => ctx.onOpenPanel('versions'),
    }]),
    ...(note.isEncrypted ? [] : [
      {
        id: 'share',
        label: t("workspace.share"),
        icon: <Share2 size={13}/>,
        onSelect: () => ctx.onOpenPanel('share'),
      },
      {
        id: 'share-hub',
        label: t("share.hub_title"),
        icon: <Globe size={13}/>,
        onSelect: () => ctx.onOpenPanel('share-hub'),
      },
    ]),
    {
      id: 'export-md',
      label: t("workspace.export_markdown"),
      icon: <FileText size={13}/>,
      onSelect: () => ctx.onExport('md'),
    },
    {
      id: 'export-html',
      label: t("workspace.export_html"),
      icon: <FileCode size={13}/>,
      onSelect: () => ctx.onExport('html'),
    },
    {
      id: 'export-pdf',
      label: t("workspace.export_pdf"),
      icon: <FileDown size={13}/>,
      onSelect: () => ctx.onExport('pdf'),
    },
    ...noteLockMenuItems(note, unlocked),
    ...offlineNoteMenuItems(note),
  ];
  const exportMenuItems: MenuItem[] = [
    { id: 'md', label: t("workspace.export_markdown"), icon: <FileText size={13}/>, onSelect: () => ctx.onExport('md') },
    { id: 'html', label: t("workspace.export_html"), icon: <FileCode size={13}/>, onSelect: () => ctx.onExport('html') },
    { id: 'pdf', label: t("workspace.export_pdf"), icon: <FileDown size={13}/>, onSelect: () => ctx.onExport('pdf') },
  ];
  const groupedItems: MenuItem[] = [
    { id: 'layout-live', label: t("workspace.editing_mode"), checked: layout === 'live', onSelect: () => ctx.onSetEditorLayout('live') },
    { id: 'layout-split', label: t("workspace.split_view"), checked: layout === 'split', onSelect: () => ctx.onSetEditorLayout('split') },
    { id: 'layout-preview', label: t("workspace.reading_mode"), checked: layout === 'preview', onSelect: () => ctx.onSetEditorLayout('preview') },
    {
      id: 'star',
      label: note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites"),
      icon: <Star size={13}/>,
      separatorBefore: true,
      onSelect: ctx.onToggleStar,
    },
    ...(note.isEncrypted ? [] : [
      {
        id: 'backlinks',
        label: t("common.backlinks"),
        icon: <LinkIcon size={13}/>,
        checked: backlinksOpen && paneActive,
        onSelect: ctx.onToggleBacklinks,
      },
      {
        id: 'local-graph',
        label: t("graph.local_graph"),
        icon: <Waypoints size={13}/>,
        checked: localGraphOpen && paneActive,
        onSelect: ctx.onToggleLocalGraph,
      },
    ]),
    {
      id: 'outline',
      label: t("common.outline"),
      icon: <ListTree size={13}/>,
      checked: outlineOpen && paneActive,
      onSelect: ctx.onToggleOutline,
    },
    ...mobileItems,
  ];
  return { exportMenuItems, mobileItems, groupedItems };
}
