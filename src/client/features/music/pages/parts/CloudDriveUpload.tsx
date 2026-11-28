import type { ReactElement, RefObject } from 'react'
import { Upload } from 'lucide-react'
import { MUSIC_ALL_FORMATS } from '@shared/music/constants'
import { Button } from '../../../../components/primitives'

const UPLOAD_ACCEPT = MUSIC_ALL_FORMATS.map((format) => `.${format}`).join(',')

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

export function UploadInput({ inputRef, onUpload }: {
  inputRef: RefObject<HTMLInputElement | null>
  onUpload: (files: readonly File[]) => void
}): ReactElement {
  return (
    <input
      ref={inputRef}
      type="file"
      hidden
      multiple
      accept={UPLOAD_ACCEPT}
      onChange={(event) => {
        const files = [...(event.target.files ?? [])]
        event.target.value = ''
        onUpload(files)
      }}
    />
  )
}
