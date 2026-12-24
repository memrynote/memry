import { type DragEvent, useRef, useState } from 'react'

import { toast } from 'sonner'

import { useT } from '@memry/i18n/renderer'

import { dropSource } from '@/hooks/use-file-drop'
import { dropErrorMessage, uriFileName, withStagedFiles } from '@/lib/drop-stage'
import { FileText, Paperclip, X } from '@/lib/icons'
import { formatBytes } from '@/lib/format'
import { readBinary } from '@/lib/ipc-binary'
import { createLogger } from '@/lib/logger'

import { commands } from '../../../generated/bindings'
import {
  PROMPT_FILE_EXTENSIONS,
  PROMPT_FILES_MAX_BYTES,
  type PromptFile,
  type PromptFileRefusal,
  isPromptFileName,
  readPromptFile
} from './memry-file-block'

const log = createLogger('AgentComposerFiles')

const REFUSAL_KEYS = {
  unsupported_type: 'agentChat.composer.files.refused.unsupportedType',
  not_text: 'agentChat.composer.files.refused.notText',
  too_large: 'agentChat.composer.files.refused.tooLarge',
  read_failed: 'agentChat.composer.files.refused.readFailed'
} as const satisfies Record<PromptFileRefusal, string>

interface Refusal {
  name: string
  reason: PromptFileRefusal
}

type ComposerFile = PromptFile & { id: string }

export interface ComposerFiles {
  files: ComposerFile[]
  refusal: Refusal | null
  add: (incoming: Iterable<File>) => Promise<void>
  remove: (id: string) => void
  clear: () => void
  dropHandlers: {
    onDragOver: (event: DragEvent) => void
    onDropCapture: (event: DragEvent) => void
  }
}

// WebKitGTK offers an OS file drag as `text/uri-list` alone (`dropSource`).
const mayCarryFiles = (event: DragEvent): boolean => {
  const { types } = event.dataTransfer
  return types.includes('Files') || types.includes('text/uri-list')
}

/**
 * The files of an OS drop WebKitGTK hid from the page, as `File`s for `readPromptFile`. A name it
 * refuses by type stays an empty `File` and is never staged. The rest are staged by the shell and
 * read back cut one byte past the prompt budget, so an oversized file is still refused as too
 * large. Staging, even of no file, uses the drop up.
 */
async function readOsDrop(): Promise<File[]> {
  const dropped = (await commands.dropOsDragUris()).map((uri) => ({ uri, name: uriFileName(uri) }))
  const typed = dropped.filter(({ name }) => isPromptFileName(name))
  const contents = await withStagedFiles({ uris: typed.map(({ uri }) => uri) }, (paths) =>
    Promise.all(
      paths.map((path) =>
        readBinary('drop_stage_read', { path, limit: PROMPT_FILES_MAX_BYTES + 1 })
      )
    )
  )
  const read = new Map(typed.map(({ uri }, index) => [uri, contents[index]]))
  return dropped.map(({ uri, name }) => {
    const bytes = read.get(uri)
    return new File(bytes ? [bytes.slice()] : [], name)
  })
}

export function useComposerFiles(disabled: boolean): ComposerFiles {
  const [files, setFiles] = useState<ComposerFile[]>([])
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  // `add` awaits file reads, so it measures the running total from here, not a stale render.
  const filesRef = useRef<ComposerFile[]>([])
  const replaceFiles = (next: ComposerFile[]): void => {
    filesRef.current = next
    setFiles(next)
  }

  const add = async (incoming: Iterable<File>): Promise<void> => {
    const accepted = [...filesRef.current]
    let lastRefusal: Refusal | null = null
    for (const file of incoming) {
      const used = accepted.reduce((total, current) => total + current.bytes, 0)
      const result = await readPromptFile(file, used)
      if (result.ok) accepted.push({ ...result.file, id: crypto.randomUUID() })
      else lastRefusal = { name: file.name, reason: result.reason }
    }
    replaceFiles(accepted)
    setRefusal(lastRefusal)
  }

  return {
    files,
    refusal,
    add,
    remove: (id) => {
      replaceFiles(filesRef.current.filter((file) => file.id !== id))
      setRefusal(null)
    },
    clear: () => {
      replaceFiles([])
      setRefusal(null)
    },
    dropHandlers: {
      onDragOver: (event) => {
        if (disabled || !mayCarryFiles(event)) return
        event.preventDefault()
      },
      // Capture phase, so the prompt editor never sees a dropped file. A dropped web link is
      // left to the editor.
      onDropCapture: (event) => {
        if (disabled || !event.dataTransfer) return
        const source = dropSource(event.dataTransfer)
        if (!source) return
        event.preventDefault()
        event.stopPropagation()
        if (source !== 'os-drag') {
          void add(source.files)
          return
        }
        readOsDrop().then(
          (dropped) => {
            if (dropped.length > 0) {
              void add(dropped)
              return
            }
            log.warn('the OS drop holds no file')
            toast.error(dropErrorMessage({ code: 'drop_not_dropped' }))
          },
          (error: unknown) => {
            log.error('could not read the files of the OS drop', error)
            toast.error(dropErrorMessage(error))
          }
        )
      }
    }
  }
}

export function AttachFileButton({
  disabled,
  onFiles
}: {
  disabled: boolean
  onFiles: (files: File[]) => void
}): React.JSX.Element {
  const { t } = useT('common')
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        accept={PROMPT_FILE_EXTENSIONS.join(',')}
        data-testid="agent-file-input"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (picked.length > 0) onFiles(picked)
        }}
      />
      <button
        type="button"
        aria-label={t('agentChat.composer.files.attach')}
        title={t('agentChat.composer.files.attach')}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Paperclip className="size-3.5" aria-hidden="true" />
      </button>
    </>
  )
}

export function ComposerFileChips({
  files,
  refusal,
  onRemove
}: Pick<ComposerFiles, 'files' | 'refusal'> & {
  onRemove: (id: string) => void
}): React.JSX.Element | null {
  const { t } = useT('common')
  if (files.length === 0 && !refusal) return null
  return (
    <div className="flex flex-col gap-1.5">
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {files.map((file) => (
            <li
              key={file.id}
              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/50 py-0.5 ps-1.5 pe-0.5 text-xs"
            >
              <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 truncate font-medium">{file.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {formatBytes(file.bytes)}
              </span>
              <button
                type="button"
                aria-label={t('agentChat.composer.removeAttachment', { label: file.name })}
                onClick={() => onRemove(file.id)}
                className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {refusal && (
        <p role="alert" className="text-xs text-destructive">
          {t(REFUSAL_KEYS[refusal.reason], { name: refusal.name })}
        </p>
      )}
    </div>
  )
}
