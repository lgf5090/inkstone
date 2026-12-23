import { useMemo } from 'react'
import type { CollectionNode, KeyValue } from '@shared/development/api-tester/types'
import { defaultRequest } from '@shared/development/api-tester/state'
import { Modal } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useApiTesterStore } from '../store'
import { activeVariables } from '../lib/variables'
import { AuthEditor } from './AuthEditor'
import { KvEditor } from './KvEditor'
import { ScriptField } from './ScriptField'

/**
 * A folder's own variables, auth and scripts.
 *
 * Editing writes straight to the node, the same way a request tab does, so the workspace saver sees
 * one kind of change. What the folder holds is inherited by its requests; the dialog says so because
 * a setting a reader cannot see in the request they are looking at must still be explicable.
 */
export function FolderSettingsDialog({
  folderId,
  onClose,
}: {
  folderId: string | null
  onClose: () => void
}) {
  const folder = useApiTesterStore((state) => (
    folderId ? state.state.nodes.find((node) => node.id === folderId) ?? null : null
  ))
  const state = useApiTesterStore((snapshot) => snapshot.state)
  const variables = useMemo(() => activeVariables(state), [state])

  const update = (patch: Partial<CollectionNode>) => {
    if (!folder) return
    useApiTesterStore.getState().updateNode(folder.id, patch)
  }

  return (
    <Modal
      open={folder !== null}
      onClose={onClose}
      title={folder?.name ?? t('development.apitester.folder_settings')}
      description={t('development.apitester.folder_settings_hint')}
      width={640}
    >
      {folder && (
        <div className="space-y-4 pb-2">
          <section className="space-y-1">
            <h3 className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
              {t('development.apitester.folder_variables')}
            </h3>
            <KvEditor
              items={folder.variables ?? []}
              variables={variables}
              onChange={(next: KeyValue[]) => update({ variables: next })}
            />
          </section>
          <section className="space-y-1">
            <h3 className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
              {t('development.apitester.auth')}
            </h3>
            <AuthEditor
              auth={folder.auth ?? { ...defaultRequest().auth, type: 'none' }}
              variables={variables}
              context="folder"
              onChange={(auth) => update({ auth })}
            />
          </section>
          <ScriptField
            value={folder.preScript ?? ''}
            kind="pre"
            placeholder={t('development.apitester.pre_script_placeholder')}
            label={t('development.apitester.pre_script')}
            hint={t('development.apitester.pre_script_hint')}
            onChange={(preScript) => update({ preScript })}
          />
          <ScriptField
            value={folder.tests ?? ''}
            kind="tests"
            placeholder={t('development.apitester.tests_placeholder')}
            label={t('development.apitester.tests')}
            hint={t('development.apitester.tests_hint')}
            onChange={(tests) => update({ tests })}
          />
        </div>
      )}
    </Modal>
  )
}
