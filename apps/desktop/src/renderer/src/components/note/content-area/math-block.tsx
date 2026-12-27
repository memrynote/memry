import { useEffect, useState } from 'react'
import { createReactBlockSpec } from '@blocknote/react'
import { mathBlockConfig } from '@memry/editor-schema/blocks'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { Sigma } from '@/lib/icons'
import { extractErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'

/**
 * KaTeX (~390 KB + font CSS) is loaded lazily on the first math block that
 * mounts with a formula, then cached at module scope so subsequent formulas
 * render synchronously without flicker. Ordinary markdown notes pay 0 bytes.
 */
type KatexRenderToString = (
  tex: string,
  options?: { displayMode?: boolean; throwOnError?: boolean }
) => string

let cachedRenderToString: KatexRenderToString | null = null
let katexLoadPromise: Promise<KatexRenderToString> | null = null

function loadKatex(): Promise<KatexRenderToString> {
  if (cachedRenderToString) return Promise.resolve(cachedRenderToString)
  // Loaded lazily so KaTeX and its stylesheet stay out of the cold note-editor bundle.
  katexLoadPromise ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    .then(([mod]) => {
      cachedRenderToString = mod.renderToString
      return mod.renderToString
    })
    .catch((err: unknown) => {
      katexLoadPromise = null
      throw err
    })
  return katexLoadPromise
}

/** Test-only reset for the cached dynamic KaTeX loader. */
export function resetKatexLoaderForTests(): void {
  cachedRenderToString = null
  katexLoadPromise = null
}

interface MathBlockNode {
  props: { latex: string }
}

interface MathBlockEditor {
  getTextCursorPosition: () => { block: MathBlockNode }
  updateBlock: (
    block: MathBlockNode,
    update: { type: 'mathBlock'; props: { latex: string } }
  ) => void
}

/**
 * One formula as KaTeX markup, or the message it refused to render with.
 *
 * `throwOnError` is on so the failure is OURS to present: KaTeX's own fallback
 * prints the source in red inside the flow, which reads as a rendered formula
 * that is merely coloured. `trust` is left at its default `false`, so `\href`,
 * `\url` and `\includegraphics` are refused and the returned markup carries no
 * URL the user did not see — that is what makes it safe to insert as HTML.
 */
function renderFormula(
  renderToString: KatexRenderToString,
  latex: string
): { markup: string } | { error: string } {
  try {
    return { markup: renderToString(latex, { displayMode: true, throwOnError: true }) }
  } catch (err) {
    return { error: extractErrorMessage(err, latex) }
  }
}

export function MathBlockRenderer({ block, editor }: { block: MathBlockNode; editor: unknown }) {
  const { t } = useT('notes')
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote hands the renderer its editor as `unknown`; this is the structural subset the block reads
  const mathEditor = editor as MathBlockEditor
  const latex = block.props.latex
  // The popup's working copy. The block is updated when the popup closes
  // rather than on every keystroke: a prop write re-renders this node view,
  // and a node view that re-renders under an open popover takes the caret out
  // of the textarea with it.
  const [draft, setDraft] = useState(latex)
  const [isEditing, setIsEditing] = useState(false)
  const [katexRenderer, setKatexRenderer] = useState<KatexRenderToString | null>(
    () => cachedRenderToString
  )
  const [loadError, setLoadError] = useState<string | null>(null)

  const source = isEditing ? draft : latex

  useEffect(() => {
    if (!source || katexRenderer) return undefined
    let cancelled = false
    void loadKatex()
      .then((fn) => {
        if (!cancelled) {
          setLoadError(null)
          setKatexRenderer(() => fn)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(extractErrorMessage(err, source))
      })
    return () => {
      cancelled = true
    }
  }, [source, katexRenderer])

  const preview = !source
    ? null
    : katexRenderer
      ? renderFormula(katexRenderer, source)
      : loadError
        ? { error: loadError }
        : null

  const openEditor = (open: boolean): void => {
    if (open) {
      setDraft(latex)
      setIsEditing(true)
      return
    }
    setIsEditing(false)
    if (draft !== latex) {
      mathEditor.updateBlock(block, { type: 'mathBlock', props: { latex: draft } })
    }
  }

  return (
    // `w-full min-w-0`: BlockNote's block content is a flex row, which shrank
    // this block to its formula and left it at the start edge (#3929).
    <div className="math-block my-2 w-full min-w-0" contentEditable={false}>
      <Popover open={isEditing} onOpenChange={openEditor}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              'flex w-full cursor-pointer items-center justify-center rounded-md px-3 py-3 text-center',
              'transition-colors duration-(--duration-instant) hover:bg-surface-active',
              !source && 'justify-start gap-2 text-sm text-muted-foreground'
            )}
            aria-label={t('editor.math.edit')}
            data-math-empty={source ? undefined : 'true'}
          >
            {!source ? (
              <>
                <Sigma className="size-4" />
                {t('editor.math.empty')}
              </>
            ) : preview === null ? (
              <span
                className="max-w-full overflow-x-auto overflow-y-hidden font-mono text-xs text-muted-foreground"
                aria-busy="true"
              >
                {source}
              </span>
            ) : 'markup' in preview ? (
              // KaTeX escapes every character of the source it echoes and
              // refuses link commands under the default `trust: false`, so the
              // markup below holds no author-supplied URL or attribute.
              // A formula wider than the column scrolls inside it instead of
              // spilling past both edges of the centered button.
              <span
                className="max-w-full overflow-x-auto overflow-y-hidden"
                dangerouslySetInnerHTML={{ __html: preview.markup }}
              />
            ) : (
              <span className="text-start font-mono text-xs text-destructive">{preview.error}</span>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent align="center" className="w-[360px] p-2">
          <Textarea
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- input opens inside a popover/dialog the user just invoked, so focus must land here
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // Enter breaks the line, as it does in any multi-line source.
              // Mod+Enter is the commit, which is also what Escape does
              // through Radix's own dismiss.
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                openEditor(false)
              }
            }}
            spellCheck={false}
            rows={3}
            className="min-h-[72px] resize-y font-mono text-xs"
            placeholder={t('editor.math.placeholder')}
            aria-label={t('editor.math.sourceLabel')}
          />
          <p className="mt-2 px-1 text-[11px] text-muted-foreground">{t('editor.math.hint')}</p>
        </PopoverContent>
      </Popover>
    </div>
  )
}

// Type/props/content and the `$$…$$` on-disk form come from the shared package
// so the main process registers the same node and writes the same bytes. No
// `contentRef`: BlockNote 0.54 hands none to a block declared `content: "none"`.
export const createMathBlock = createReactBlockSpec(mathBlockConfig, {
  render: (props) => (
    <MathBlockRenderer block={props.block as MathBlockNode} editor={props.editor} />
  )
})

export function getMathSlashMenuItem(
  editor: unknown,
  labels: { title: string; group: string; subtext: string }
) {
  return {
    title: labels.title,
    onItemClick: () => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote hands the renderer its editor as `unknown`; this is the structural subset the block reads
      const mathEditor = editor as MathBlockEditor
      const currentBlock = mathEditor.getTextCursorPosition().block
      mathEditor.updateBlock(currentBlock, { type: 'mathBlock', props: { latex: '' } })
    },
    aliases: ['math', 'equation', 'formula', 'latex', 'katex', 'tex'],
    group: labels.group,
    subtext: labels.subtext
  }
}
