/** Backup, settings, templates and quick-add API methods. */
import { CLIENT_ID, request, toQuery } from './api-core'
import { publishBroadcast } from './db'
import type { BackupRun, BackupTarget, BackupTargetInput, BackupTargetPatchInput, CommunityTemplate, CommunityTemplateInput, TestConnectionResult, UserSettings } from '@shared/types'

export const workspaceApi = {
  backup: {
    targets: () => request<{ targets: BackupTarget[] }>('/api/backup/targets'),
    create: (body: BackupTargetInput) => request<BackupTarget>('/api/backup/targets', { method: 'POST', body }),
    patch: (id: string, body: BackupTargetPatchInput) =>
      request<BackupTarget>(`/api/backup/targets/${id}`, { method: 'PATCH', body }),
    remove: (id: string) => request<{ ok: true }>(`/api/backup/targets/${id}`, { method: 'DELETE' }),
    test: (id: string, body: Partial<BackupTargetInput> = {}) =>
      request<TestConnectionResult>(`/api/backup/targets/${id}/test`, { method: 'POST', body }),
    testDraft: (body: BackupTargetInput) =>
      request<TestConnectionResult>('/api/backup/test', { method: 'POST', body }),
    run: (targetIds?: string[]) => request<BackupRun>('/api/backup/run', { method: 'POST', body: { targetIds } }),
    runs: () => request<{ runs: BackupRun[] }>('/api/backup/runs'),
  },

  settings: {
    get: () => request<UserSettings>('/api/settings'),
    save: (body: Partial<UserSettings>) =>
      request<UserSettings>('/api/settings', { method: 'PUT', body }).then((settings) => {
        publishBroadcast({ type: 'settings-changed', clientId: CLIENT_ID })
        return settings
      }),
    stats: () => request<Record<string, number>>('/api/settings/stats'),
  },

  communityTemplates: {
    list: (before?: string, limit = 50) =>
      request<{ templates: CommunityTemplate[]; hasMore: boolean; nextCursor: string | null }>(
        `/api/templates/community?limit=${encodeURIComponent(String(limit))}${before ? `&before=${encodeURIComponent(before)}` : ''}`,
      ),
    publish: (body: CommunityTemplateInput) =>
      request<{ template: CommunityTemplate }>('/api/templates/community', { method: 'POST', body }),
    remove: (id: string) => request<{ ok: true }>(`/api/templates/community/${id}`, { method: 'DELETE' }),
    use: (id: string) => request<{ uses: number }>(`/api/templates/community/${id}/use`, { method: 'POST' }),
  },

  templateLibrary: {
    load: () => request<{ savedAt: number; library: unknown }>('/api/templates/library'),
    save: (library: string) =>
      request<{ savedAt: number }>('/api/templates/library', { method: 'PUT', body: { library } }),
  },

  quickadd: {
    load: () => request<{ savedAt: number; library: unknown }>('/api/quickadd/library'),
    save: (library: string) =>
      request<{ savedAt: number }>('/api/quickadd/library', { method: 'PUT', body: { library } }),
    fieldValues: (query: { name: string; folder?: string; tag?: string; excludeTag?: string; limit?: number }) =>
      request<{ values: string[] }>(`/api/quickadd/field-values${toQuery(query)}`),
    fieldNotes: (query: { name: string; value?: string; folder?: string; tag?: string; excludeTag?: string; limit?: number }) =>
      request<{ notes: { id: string, title: string }[] }>(`/api/quickadd/field-notes${toQuery(query)}`),
  },
}
