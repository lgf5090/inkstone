/**
 * Toolbar for read-only device-local music connections.
 *
 * Browsers with the File System Access API pick a folder once and restore it on later visits;
 * elsewhere the same panel falls back to a multi-file picker. Both paths only read files and keep
 * playback in this page, so the panel states clearly that nothing is uploaded or deleted on disk.
 */
import { useEffect, useRef, type ChangeEvent, type ReactElement } from 'react'
import { FileAudio, FolderOpen, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicText } from './labels'
import { useLocalDeviceStore, type LocalDeviceActionResult } from '../local-device/store'
import type { LocalDeviceDirectory } from '../local-device/types'

type PickerWindow = Window & { showDirectoryPicker?: unknown }

const FILE_ACCEPT = 'audio/*,.mp3,.flac,.m4a,.aac,.ogg,.oga,.opus,.wav,.mp4,.m4v,.lrc,.jpg,.jpeg,.png,.webp,.gif,.avif'

function reportFailure(titleKey: Parameters<typeof musicText>[0], result: LocalDeviceActionResult): void {
  if (result.ok) return
  useUi.getState().toast({
    title: musicText(titleKey),
    description: result.error ?? undefined,
    tone: 'danger',
  })
}

export function LocalDevicePanel(): ReactElement {
  const directories = useLocalDeviceStore((state) => state.directories)
  const error = useLocalDeviceStore((state) => state.error)
  const inputRef = useRef<HTMLInputElement>(null)
  const directoryPickerSupported = typeof window !== 'undefined'
    && typeof (window as unknown as PickerWindow).showDirectoryPicker === 'function'

  useEffect(() => {
    void useLocalDeviceStore.getState().initialize()
  }, [])

  const connectDirectory = async (): Promise<void> => {
    reportFailure('music.local.device_connect_failed', await useLocalDeviceStore.getState().connectDirectory())
  }

  const chooseFiles = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    reportFailure('music.local.device_connect_failed', await useLocalDeviceStore.getState().connectFiles(files))
  }

  const restorePermission = async (directoryId: string): Promise<void> => {
    reportFailure(
      'music.local.device_restore_failed',
      await useLocalDeviceStore.getState().restorePermission(directoryId),
    )
  }

  const rescan = async (directoryId: string): Promise<void> => {
    reportFailure('music.local.device_scan_failed', await useLocalDeviceStore.getState().rescanDirectory(directoryId))
  }

  const removeDirectory = async (directory: LocalDeviceDirectory): Promise<void> => {
    const approved = await confirm({
      title: musicText('music.local.device_remove_confirm_title'),
      description: musicText('music.local.device_remove_confirm_body', { name: directory.name }),
      confirmLabel: musicText('music.local.device_remove'),
      tone: 'danger',
    })
    if (!approved) return
    await useLocalDeviceStore.getState().removeDirectory(directory.id)
  }

  const clearAll = async (): Promise<void> => {
    const approved = await confirm({
      title: musicText('music.local.device_clear_confirm_title'),
      description: musicText('music.local.device_clear_confirm_body'),
      confirmLabel: musicText('music.local.device_clear'),
      tone: 'danger',
    })
    if (!approved) return
    await useLocalDeviceStore.getState().clearAll()
  }

  return (
    <section
      className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-[var(--sp-3)] py-[var(--sp-3)]"
      aria-label={musicText('music.local.device_title')}
    >
      <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
        <div className="flex min-w-[220px] flex-1 flex-col gap-0.5">
          <h2 className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
            {musicText('music.local.device_title')}
          </h2>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {musicText('music.local.device_description')}
          </p>
        </div>
        {directoryPickerSupported && (
          <Button
            size="sm"
            variant="secondary"
            icon={<FolderOpen size={14} aria-hidden="true" />}
            onClick={() => { void connectDirectory() }}
          >
            {musicText('music.local.device_connect_directory')}
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          icon={<FileAudio size={14} aria-hidden="true" />}
          onClick={() => inputRef.current?.click()}
        >
          {musicText('music.local.device_pick_files')}
        </Button>
        {directories.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => { void clearAll() }}>
            {musicText('music.local.device_clear')}
          </Button>
        )}
      </div>

      {!directoryPickerSupported && (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {musicText('music.local.device_unsupported')}
        </p>
      )}

      {error && (
        <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">
          {error}
        </p>
      )}

      <input
        ref={inputRef}
        type="file"
        hidden
        multiple
        accept={FILE_ACCEPT}
        onChange={(event) => { void chooseFiles(event) }}
      />

      {directories.length > 0 && (
        <ul className="flex flex-col gap-[var(--sp-1)]">
          {directories.map((directory) => (
            <li
              key={directory.id}
              className="flex flex-wrap items-center gap-[var(--sp-2)] text-[length:var(--text-11)] text-[var(--text-secondary)]"
            >
              <span className="font-medium text-[var(--text-primary)]">{directory.name}</span>
              <span className="tabular-nums text-[var(--text-tertiary)]">
                {musicText('music.local.device_file_count', { count: directory.fileCount })}
              </span>
              {directory.permission !== 'granted' && (
                <span className="text-[var(--warning)]">{musicText('music.local.device_permission_needed')}</span>
              )}
              {directory.scanning && (
                <span role="status" className="text-[var(--text-tertiary)]">
                  {musicText('music.local.device_scanning')}
                </span>
              )}
              {!directory.scanning && directory.summary && (
                <span className="tabular-nums text-[var(--text-tertiary)]">
                  {musicText('music.local.device_scan_summary', {
                    added: directory.summary.added,
                    updated: directory.summary.updated,
                    unchanged: directory.summary.unchanged,
                    removed: directory.summary.removed,
                  })}
                </span>
              )}
              {!directory.scanning && directory.summary?.truncated && (
                <span className="text-[var(--warning)]">{musicText('music.local.device_scan_truncated')}</span>
              )}
              {!directory.scanning && (directory.summary?.skipped ?? 0) > 0 && (
                <span className="text-[var(--warning)]">
                  {musicText('music.local.device_scan_skipped', { count: directory.summary?.skipped ?? 0 })}
                </span>
              )}
              {directory.error && (
                <span role="alert" className="text-[var(--danger)]">{directory.error}</span>
              )}
              <span className="ms-auto flex items-center gap-[var(--sp-1)]">
                {directory.kind === 'directory' && directory.permission !== 'granted' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<ShieldCheck size={14} aria-hidden="true" />}
                    onClick={() => { void restorePermission(directory.id) }}
                  >
                    {musicText('music.local.device_restore_permission')}
                  </Button>
                )}
                {directory.kind === 'directory' && directory.permission === 'granted' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<RefreshCw size={14} aria-hidden="true" />}
                    disabled={directory.scanning}
                    onClick={() => { void rescan(directory.id) }}
                  >
                    {musicText('music.local.device_rescan')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Trash2 size={14} aria-hidden="true" />}
                  disabled={directory.scanning}
                  aria-label={musicText('music.local.device_remove_named', { name: directory.name })}
                  onClick={() => { void removeDirectory(directory) }}
                >
                  {musicText('music.local.device_remove')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
