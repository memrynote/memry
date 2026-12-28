import { useEffect, useState } from 'react'
import type mermaid from 'mermaid'
import { parsePreCodeContent, plainContentToString } from '@blocknote/core'
import { insertOrUpdateBlockForSlashMenu } from '@blocknote/core/extensions'
import {
  PreviewPlaceholder,
  SourceBlockWithPreview,
  createReactBlockSpec,
  type ReactCustomBlockRenderProps
} from '@blocknote/react'
import { diagramConfig } from '@memry/editor-schema/blocks'
import type { EditorSchema } from './editor-schema'

// `@blocknote/diagram-block` statically imports `mermaid` (~670 KB + diagram
// chunks). Keeping the block schema, parse rule, slash menu entry and
// `SourceBlockWithPreview` shell here lets cold startup and ordinary markdown
// notes avoid downloading or parsing mermaid until a diagram block actually
// mounts.

interface DiagramBlockDictionary {
  block: {
    add_source_text: string
    input_placeholder: string
    preview_error_text: string
    preview_label: string
  }
  slash_menu: {
    diagram: {
      title: string
      subtext: string
      aliases: string[]
      group: string
    }
  }
}

const DEFAULT_DIAGRAM_DICTIONARY: DiagramBlockDictionary = {
  block: {
    add_source_text: 'Add a Mermaid diagram',
    input_placeholder: 'Enter diagram code',
    preview_error_text: 'Invalid diagram (click to edit)',
    preview_label: 'Mermaid diagram'
  },
  slash_menu: {
    diagram: {
      title: 'Diagram',
      subtext: 'Diagram rendered from Mermaid source',
      aliases: ['mermaid', 'diagram', 'flowchart', 'chart', 'graph'],
      group: 'Advanced'
    }
  }
}

type MermaidRendererModule = {
  mermaid: typeof mermaid
  initializeMermaid: () => void
  trimDiagramSVG: (svg: string) => string
  withSVGFontFamily: (svg: string, fontFamily: string) => string
}

let mermaidModuleCache: MermaidRendererModule | null = null
let mermaidModulePromise: Promise<MermaidRendererModule> | null = null
let previewIdCounter = 0

function loadMermaidRenderer(): Promise<MermaidRendererModule> {
  if (mermaidModuleCache) return Promise.resolve(mermaidModuleCache)
  // Loaded lazily so mermaid (~670 KB) stays out of the cold note-editor bundle.
  mermaidModulePromise ??= Promise.all([import('mermaid'), import('@blocknote/diagram-block')])
    .then(([mermaidMod, diagramMod]) => {
      const resolved: MermaidRendererModule = {
        mermaid: mermaidMod.default,
        initializeMermaid: diagramMod.initializeMermaid,
        trimDiagramSVG: diagramMod.trimDiagramSVG,
        withSVGFontFamily: diagramMod.withSVGFontFamily
      }
      mermaidModuleCache = resolved
      return resolved
    })
    .catch((err: unknown) => {
      mermaidModulePromise = null
      throw err
    })
  return mermaidModulePromise
}

function getDiagramDictionary(editor: unknown): DiagramBlockDictionary {
  if (
    typeof editor === 'object' &&
    editor !== null &&
    'dictionary' in editor &&
    typeof editor.dictionary === 'object' &&
    editor.dictionary !== null &&
    'diagram' in editor.dictionary &&
    editor.dictionary.diagram
  ) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote dictionary extensions are untyped on generic editor instances
    return editor.dictionary.diagram as DiagramBlockDictionary
  }
  return DEFAULT_DIAGRAM_DICTIONARY
}

function MermaidLogoIcon() {
  return (
    <svg
      stroke="currentColor"
      fill="currentColor"
      strokeWidth="0"
      viewBox="0 0 24 24"
      height="1em"
      width="1em"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path d="M23.99 2.115A12.223 12.223 0 0 0 12 10.149 12.223 12.223 0 0 0 .01 2.115a12.23 12.23 0 0 0 5.32 10.604 6.562 6.562 0 0 1 2.845 5.423v3.754h7.65v-3.754a6.561 6.561 0 0 1 2.844-5.423 12.223 12.223 0 0 0 5.32-10.604Z" />
    </svg>
  )
}

function DiagramSlashIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      height={size}
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path d="M3 15m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z" />
      <path d="M15 15m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z" />
      <path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z" />
      <path d="M6 15v-1a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v1" />
      <path d="M12 9l0 3" />
    </svg>
  )
}

function useLazyMermaidSVG(
  source: string,
  domElement: HTMLElement | undefined
): { svg: string; error: string | undefined } {
  const [rendered, setRendered] = useState<{
    source: string
    svg: string
    error: string | undefined
  }>({ source: '', svg: '', error: undefined })

  const trimmedSource = source.trim()

  useEffect(() => {
    if (!trimmedSource) return undefined

    let cancelled = false
    const fontFamily = domElement ? getComputedStyle(domElement).fontFamily : undefined

    void (async () => {
      try {
        const {
          mermaid: mermaidLib,
          initializeMermaid,
          trimDiagramSVG,
          withSVGFontFamily
        } = await loadMermaidRenderer()
        if (cancelled) return
        initializeMermaid()
        const id = `mermaid-preview-${previewIdCounter++}`
        await mermaidLib.parse(trimmedSource)
        const { svg: rawSvg } = await mermaidLib.render(id, trimmedSource)
        if (!cancelled) {
          const trimmed = trimDiagramSVG(rawSvg)
          setRendered({
            source: trimmedSource,
            svg: fontFamily ? withSVGFontFamily(trimmed, fontFamily) : trimmed,
            error: undefined
          })
        }
      } catch (err) {
        if (!cancelled) {
          setRendered({
            source: trimmedSource,
            svg: '',
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [trimmedSource, domElement])

  if (!trimmedSource || rendered.source !== trimmedSource) {
    return { svg: '', error: undefined }
  }

  return { svg: rendered.svg, error: rendered.error }
}

function parseDiagramCodeElement(el: HTMLElement): Record<string, never> | undefined {
  if (el.tagName !== 'PRE') return undefined
  const code = el.firstElementChild
  if (el.childElementCount !== 1 || code?.tagName !== 'CODE') return undefined
  const language =
    code.getAttribute('data-language') ||
    code.className
      .split(' ')
      .find((name) => name.startsWith('language-'))
      ?.replace('language-', '')
  return language === 'mermaid' ? {} : undefined
}

function parseDiagramCodeContent(options: Parameters<typeof parsePreCodeContent>[0]) {
  return parsePreCodeContent(options, 'diagram')
}

export function LazyDiagramBlockView(props: ReactCustomBlockRenderProps<typeof diagramConfig>) {
  const source = plainContentToString(props.block.content).trim()
  const { svg, error } = useLazyMermaidSVG(source, props.editor.domElement)
  const dict = getDiagramDictionary(props.editor).block

  return (
    <SourceBlockWithPreview
      block={props.block}
      editor={props.editor}
      contentRef={props.contentRef}
      source={source}
      preview={
        svg ? (
          <figure
            style={{ display: 'flex', justifyContent: 'center', margin: 0 }}
            aria-label={dict.preview_label}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : undefined
      }
      error={error}
      errorPreview={
        <PreviewPlaceholder error icon={<MermaidLogoIcon />} text={dict.preview_error_text} />
      }
      emptySourcePlaceholder={
        <PreviewPlaceholder icon={<MermaidLogoIcon />} text={dict.add_source_text} />
      }
      sourcePlaceholder={dict.input_placeholder}
    />
  )
}

export const createLazyDiagramBlockSpec = createReactBlockSpec(diagramConfig, {
  meta: {
    code: true,
    defining: true,
    isolating: false,
    highlight: () => 'mermaid',
    hasPreview: true,
    hardBreakShortcut: 'enter'
  },
  parse: parseDiagramCodeElement,
  parseContent: parseDiagramCodeContent,
  runsBefore: ['codeBlock'],
  render: LazyDiagramBlockView,
  toExternalHTML: (props) => (
    <pre>
      <code className="language-mermaid" data-language="mermaid" ref={props.contentRef} />
    </pre>
  )
})

export function getDiagramSlashMenuItems(editor: EditorSchema['BlockNoteEditor']) {
  if (!('diagram' in editor.schema.blockSchema)) return []
  return [
    {
      ...getDiagramDictionary(editor).slash_menu.diagram,
      icon: <DiagramSlashIcon size={18} />,
      onItemClick: () => {
        insertOrUpdateBlockForSlashMenu(editor, {
          type: 'diagram',
          content: 'graph TD\n    A[Start] --> B[Stop]'
        })
      }
    }
  ]
}

/** Test-only reset for the cached dynamic mermaid loader. */
export function resetDiagramLoaderForTests(): void {
  mermaidModuleCache = null
  mermaidModulePromise = null
}
