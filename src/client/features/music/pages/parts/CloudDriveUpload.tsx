import type { ReactElement, RefObject } from 'react'
import { Upload } from 'lucide-react'
import { MUSIC_ALL_FORMATS } from '@shared/music/constants'
import { Button } from '../../../../components/primitives'
import { SIDE_CAR_ACCEPT } from '../../upload-sidecars'

const UPLOAD_ACCEPT = `${MUSIC_ALL_FORMATS.map((format) => `.${format}`).join(',')},${SIDE_CAR_ACCEPT}`

export function UploadButton({ uploading, onClick, children }: {
  uploading: boolean
  onClick: () => void
  children: ReactElement | string
}): ReactElement {
  return (
    <Button size="sm" variant="secondary" icon={<Upload size={13} />} loading={uploading} onClick={onClick}>
      {children}
    </Button>
  )
}

export function UploadInput({ inputRef, onUpload, directory = false, label }: {
  inputRef: RefObject<HTMLInputElement | null>
  onUpload: (files: readonly File[]) => void
  directory?: boolean
  label?: string
}): ReactElement {
  return (
    <input
      ref={(node) => {
        inputRef.current = node
        if (node) {
          if (directory) node.setAttribute('webkitdirectory', '')
          else node.removeAttribute('webkitdirectory')
        }
      }}
      type="file"
      hidden
      multiple
      accept={directory ? undefined : UPLOAD_ACCEPT}
      aria-label={label}
      onChange={(event) => {
        const files = [...(event.target.files ?? [])]
        event.target.value = ''
        onUpload(files)
      }}
    />
  )
}
