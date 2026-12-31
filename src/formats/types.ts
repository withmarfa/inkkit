import type { Ctx } from '@milkdown/kit/ctx'
import type {
  Fragment,
  Node as ProseNode,
  Slice,
} from '@milkdown/kit/prose/model'
import type { EditorState, Transaction } from '@milkdown/kit/prose/state'
import type { ResolvedLabels } from '../labels'
import type { DiagramStore } from '../mermaid'
import type {
  ClipboardInput,
  ClipboardOutput,
  DocumentContext,
  DocumentFormat,
  DocumentVersion,
  EditorLabels,
  FileAdapter,
  FormatPromise,
  ImageAdapter,
  PrintableDocument,
  PrintableOptions,
} from '../types'

export interface SavedText extends DocumentVersion {
  readonly format: DocumentFormat
  readonly text: string
  readonly dirty: boolean
}

export interface RichTextBehaviour {
  allows(tr: Transaction, before: EditorState): boolean
  linkedUnderlines(
    doc: ProseNode,
    from: number,
    to: number,
  ): { from: number; to: number }[]
  tableFits(rows: number, columns: number): boolean
  inLink(state: EditorState): boolean
  paste(
    input: ClipboardInput,
    state: EditorState,
    linkSchemes: ReadonlySet<string>,
  ): Slice
  copy(
    state: EditorState,
    linkSchemes: ReadonlySet<string>,
    labels: ResolvedLabels,
  ): { text: string; html: string }
}

export interface FormatSource {
  readonly baseline: ProseNode
  serialize?(doc: ProseNode, carried?: WeakSet<ProseNode>): string
}

/** `context()` names a new operation, so call it only when an adapter needs it. */
export interface FormatOutput {
  ctx(): Ctx
  element(): HTMLTextAreaElement
  sourceMode(): boolean
  exportDocument(text: string): ProseNode
  images(): ImageAdapter | undefined
  files(): FileAdapter | undefined
  linkSchemes(): ReadonlySet<string>
  context(): DocumentContext
  diagrams(): DiagramStore
  root(): HTMLElement
  richTextMarkdown(content: Slice): string
  remember<T extends { text: string; html: string }>(
    output: T,
    markdown: string,
    content: Fragment,
    privateSource?: boolean,
  ): T
}

export type PrintableContent = Pick<
  PrintableDocument,
  'html' | 'styles' | 'assets' | 'warnings'
>

export interface PrintRequest {
  readonly text: string
  readonly doc: ProseNode
  readonly signal: AbortSignal
  readonly output: FormatOutput
  readonly images: Pick<ImageAdapter, 'exportImage'> | undefined
  readonly diagrams: DiagramStore
  readonly missingImages: PrintableOptions['missingImages']
}

export interface ClipboardRequest {
  readonly snapshot: SavedText
  readonly all: boolean
  readonly version: DocumentVersion
  readonly output: FormatOutput
  run<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T>
  assertCurrent(): void
}

export interface FormatHandler {
  readonly format: DocumentFormat
  readonly promise: FormatPromise
  readonly literalOnly: boolean
  readonly sourceMode: boolean
  readonly formattedLabel: keyof Pick<
    EditorLabels,
    'formattedEditor' | 'richTextEditor'
  >
  readonly literalLabel: keyof Pick<
    EditorLabels,
    'plainTextEditor' | 'sourceEditor'
  >
  readonly headings: boolean
  readonly nativeCopy: boolean
  readonly keepsInsertedLineEndings: boolean
  readonly markdownInput: boolean
  readonly richText?: RichTextBehaviour
  load(ctx: Ctx, text: string): FormatSource
  parse(ctx: Ctx, text: string): FormatSource
  pendingExport(ctx: Ctx, text: string): ProseNode | undefined
  literalPaste(input: ClipboardInput): string
  print(request: PrintRequest): Promise<PrintableContent>
  clipboard(request: ClipboardRequest): Promise<ClipboardOutput>
}
