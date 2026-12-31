/** `md` is Markdown; `txt` is literal text; `rtf` is rich text, which the host converts to and from a `RichTextDocument`. */
export type DocumentFormat = 'md' | 'txt' | 'rtf'
/** The formats whose document is text. An editor mounted without `rtf` has only these. */
export type TextDocumentFormat = 'md' | 'txt'
/** What saving promises. `exact` saves the file as is; `structure` keeps structure and marks but replaces fonts, colors and sizes; `lossy` drops something and says what. */
export type FormatPromise = 'exact' | 'structure' | 'lossy'
/** A format the host offered at mount, with what saving it promises. */
export interface OfferedFormat {
  format: DocumentFormat
  promise: FormatPromise
}
/** What every adapter call receives. The operation ID is opaque and differs for each call. */
export interface DocumentContext {
  documentId: string
  generation: number
  operationId: string
}
/** A document to load. `generation` must exceed the loaded one. Without `rtf` in the mounted formats, every input is text. */
export type DocumentInput<F extends DocumentFormat = TextDocumentFormat> =
  F extends 'rtf' ? RichTextDocumentInput : TextDocumentInput
/** A Markdown or TXT document to load. */
export interface TextDocumentInput {
  documentId: string
  generation: number
  format: TextDocumentFormat
  text: string
}
/** An RTF document to load, as the host's converter read it. */
export interface RichTextDocumentInput {
  documentId: string
  generation: number
  format: 'rtf'
  document: RichTextDocument
}

/** The JSON form of an RTF file the host converts. Version 1 is the only version. */
export interface RichTextDocument {
  version: 1
  blocks: RichTextBlock[]
}
/** A paragraph, a list or a table. A list item holds a paragraph and then only lists. */
export type RichTextBlock =
  | {
      type: 'paragraph'
      /** Absent for left alignment. */
      align?: 'center' | 'right' | 'justify'
      content: RichTextInline[]
    }
  | {
      type: 'list'
      ordered: boolean
      /** An ordered list's first number, 1 or more. Absent for 1. */
      start?: number
      items: RichTextListItem[]
    }
  | {
      type: 'table'
      /** Every row has the same number of cells: at most 1,000, and at most 100,000 in the table. */
      rows: RichTextTableCell[][]
    }
/** A list item: one paragraph, then only lists. */
export interface RichTextListItem {
  blocks: RichTextBlock[]
}
/** A table cell, which holds one paragraph's inline content. */
export interface RichTextTableCell {
  content: RichTextInline[]
}
/** A run of text, never empty and without line or paragraph separators, or a line break. */
export type RichTextInline =
  { type: 'text'; text: string; marks?: RichTextMark[] } | { type: 'break' }
/** An inline mark. A run holds each type at most once, and never both superscript and subscript. */
export type RichTextMark =
  | {
      type:
        | 'bold'
        | 'italic'
        | 'underline'
        | 'strikethrough'
        | 'superscript'
        | 'subscript'
        | 'code'
    }
  | { type: 'link'; href: string }

/** Something a conversion between formats could not keep. `count` is how many places lost it. */
export interface FormatLoss {
  code: FormatLossCode
  count: number
}
/** The closed list of what a conversion can lose. The API reference describes each one. */
export const formatLossCodes = [
  'heading',
  'code-block',
  'diagram',
  'quote',
  'callout',
  'task',
  'rule',
  'footnote',
  'comment',
  'highlight',
  'image',
  'file',
  'wiki-link',
  'literal',
  'link',
  'table-alignment',
  'list-start',
  'list-item-blocks',
  'list-depth',
  'link-underline',
  'invalid-character',
  'alignment',
  'mark-spaces',
  'empty-line',
] as const
/** A kind of content a conversion can lose. */
export type FormatLossCode = (typeof formatLossCodes)[number]
/** A document converted to another format, for the host to load as a new generation. */
export type ConvertedDocument =
  | { format: 'md' | 'txt'; text: string; lost: readonly FormatLoss[] }
  | {
      format: 'rtf'
      document: RichTextDocument
      lost: readonly FormatLoss[]
    }
/** Which document an output describes: the load's generation and the revision within it. */
export interface DocumentVersion {
  documentId: string
  generation: number
  revision: number
}
/** The complete current document. `dirty` is true when it differs from the last load. Without `rtf` in the mounted formats, every snapshot is text. */
export type DocumentSnapshot<F extends DocumentFormat = TextDocumentFormat> =
  F extends 'rtf' ? RichTextDocumentSnapshot : TextDocumentSnapshot
/** The complete current text of a Markdown or TXT document. */
export interface TextDocumentSnapshot
  extends TextDocumentInput, DocumentVersion {
  dirty: boolean
}
/** The complete current RTF document, in canonical form, for the host to write as RTF. */
export interface RichTextDocumentSnapshot
  extends RichTextDocumentInput, DocumentVersion {
  dirty: boolean
}
/** The closed list of failure codes. The API reference describes each one. */
export const editorErrorCodes = [
  'not-ready',
  'destroyed',
  'stale-document',
  'composition',
  'operation-pending',
  'read-only',
  'invalid-argument',
  'invalid-range',
  'hidden-text',
  'preservation',
  'image-unavailable',
  'image-unsupported',
  'diagram-unavailable',
  'file-unavailable',
  'clipboard-unavailable',
  'slash-command-failed',
  'internal',
] as const
/** The kind of failure an `InkKitError` reports. */
export type EditorErrorCode = (typeof editorErrorCodes)[number]
/** Input a person made that InkKit refused, kept so the host can give it back. */
export interface RefusedInput {
  /** The typed or composed text, or the pasted or dropped content as plain text. */
  text: string
  /** The Markdown of a paste that came with one. Left out for typing and for a drop or paste with none. */
  markdown?: string
}
/** Every failure InkKit reports. Hosts branch on `code`; `message` is for logs. `cause` holds the original error when the failure started elsewhere. `refused` holds the input a `hidden-text` refusal dropped, when the refused edit inserted text that is not already in the document. */
export class InkKitError extends Error {
  readonly code: EditorErrorCode
  readonly refused?: RefusedInput
  constructor(
    code: EditorErrorCode,
    message: string,
    options?: { cause?: unknown; refused?: RefusedInput },
  ) {
    super(message, options)
    this.name = 'InkKitError'
    this.code = code
    if (options?.refused) this.refused = options.refused
  }
}
/** Image bytes that the editor captured from a paste or drop, for the adapter to store. */
export interface CapturedImage {
  bytes: Uint8Array
  mimeType: string
  filename?: string
  /** The `src` of the HTML image the bytes belong to, when there is one. */
  source?: string
}
/** Image bytes that leave the editor in clipboard and print output. */
export interface PortableImage {
  bytes: Uint8Array
  mimeType: string
  filename?: string
}
/** The document and cancellation signal for one image import. */
export interface ImageImportContext extends DocumentContext {
  signal: AbortSignal
}
/** Stores, shows and exports the images a host owns. References stay opaque to the editor. */
export interface ImageAdapter {
  /** The display URL for `reference`, or `undefined` when the image is unavailable. */
  presentation(reference: string): { url: string } | undefined
  /** Stores the bytes and returns the reference to write into the Markdown. */
  importImage(
    input: CapturedImage,
    context: ImageImportContext,
  ): Promise<{ reference: string }>
  /** The stored bytes and type of `reference`, for portable clipboard and print output. */
  exportImage(
    reference: string,
    context: DocumentContext,
  ): Promise<PortableImage>
  /** Called for a context-menu request on an image. InkKit selects the image first. */
  contextMenu?(
    reference: string,
    point: ClientPoint,
    context: DocumentContext,
  ): void
}
/** A wiki link as authored. */
export interface WikiLinkReference {
  /** The link's Markdown as the document holds it, such as `[[Plan|Plan]]`. */
  raw: string
  /** The note name. A backslash is text, so `[[Plan\]]` names `Plan\`. Empty for a link such as `[[#Heading]]`. */
  target: string
  fragment?: string
  /** The text shown: the alias, or the target and fragment. */
  label: string
}
/** How a resolved wiki link is drawn, beyond its text. */
export interface WikiLinkPresentation {
  /** An image drawn as a mask before the link text, such as an SVG data URL. Decoration only: a URL that loads from the network or runs script is refused, and a `missing` link ignores it. */
  icon?: string
  /** The icon's CSS color: a color value or a `var()` reference. Defaults to the link text's color. */
  iconColor?: string
  /** A CSS color (a value or `var()`) the host's look fills the link with. A `missing` link ignores it. */
  tint?: string
}
/** Resolves and opens wiki links. The host owns lookup, permissions and navigation. */
export interface WikiLinkAdapter {
  /** Matches note names for a typed `[[` query. Late answers are ignored. */
  suggest?(query: string, context: FileContext): Promise<readonly string[]>
  /** Whether the target is missing, and how to draw it if it is not, for presentation only. */
  resolve?(
    reference: WikiLinkReference,
    context: DocumentContext,
  ): ({ missing?: boolean } & WikiLinkPresentation) | undefined
  /** Called by Mod-click, and by Enter or Space on the focused link. */
  open(reference: WikiLinkReference, context: DocumentContext): void
}
/** A link a person asked a menu for. InkKit selects it first, so `format('link', { destination })` changes a web link's address and `format('link')` removes it. */
export type LinkMenuTarget = {
  /** The link's text. */
  text: string
  /** The readable text the link covers, in the current snapshot. It goes stale when the document changes. */
  range: TextRange
} & (
  | {
      kind: 'web'
      /** The destination as the document holds it; for a reference link, its definition's address. It can be empty or use a scheme InkKit does not open. */
      href: string
      /** Whether Mod-click would open it. Only an openable address goes to `events.openLink`. */
      openable: boolean
    }
  | {
      kind: 'wiki'
      /** The link as authored, as `WikiLinkAdapter.open` receives it. */
      reference: WikiLinkReference
    }
)
/** A file the document refers to, as authored. */
export interface FileReference {
  /** The whole reference, including any fragment. */
  reference: string
  /** `path` for `![alt](destination)`, `wiki` for `![[name]]`. */
  kind: 'path' | 'wiki'
  /** The embed's Markdown as the document holds it, such as `![alt](a\_b.png)`. */
  raw: string
  /** The reference without its fragment. Use it to find the file. */
  target: string
  /** Everything after the separating `#`, such as `t=10` or `page=3`. */
  fragment?: string
  label?: string
  /** The authored width in pixels. */
  width?: number
}
/** The context of a file call. Abandon the work when `signal` aborts. */
export interface FileContext extends DocumentContext {
  signal: AbortSignal
}
/** How the host shows a file. `url` must be private to the host and usable offline. */
export type FilePresentation =
  | {
      kind: 'image' | 'audio' | 'video' | 'pdf'
      url: string
      label?: string
      mimeType?: string
    }
  | {
      kind: 'file'
      label?: string
      /** `'fill'` stretches the card to the full width of the column. */
      layout?: 'fill'
      /** `'card'` makes the whole card the one control that calls `FileAdapter.open`. */
      activation?: 'card'
      /** `'placeholder'` draws one quiet line in place of a card, for a file not shown yet. `layout` and `activation` have no effect on it. */
      appearance?: 'placeholder'
      /** The small picture drawn before a placeholder's label. Only a placeholder uses it. */
      symbol?: 'image' | 'file'
      /** The text of the placeholder's button, which calls `FileAdapter.open` for this reference. Without it, or without `open`, there is no button. */
      action?: string
      /** Icon buttons drawn in the card's corner before Open. A placeholder and an `activation: 'card'` card take none: a presentation that gives them is refused. */
      actions?: readonly FileCardAction[]
    }
  | { kind: 'missing'; label?: string }
  | { kind: 'error'; label?: string; message: string }
/** An action a host adds to a file card, such as a quick look: an icon button shown on hover or focus, and always on a device with no hover. It works in a read-only editor. */
export interface FileCardAction {
  /** The button's accessible name and hover help, used as given. */
  label: string
  /** An image drawn as a mask in the button's color. A URL that loads from the network or runs script is refused. */
  icon: string
  /** Called by a click, or by Enter or Space on the focused button. */
  run(reference: FileReference, context: DocumentContext): void
}
/** Resolves, exports and opens files. The host owns storage, permissions and native actions. */
export interface FileAdapter {
  /** Decides what kind of file `reference` is and how to show it. InkKit never guesses from the extension. */
  resolve(
    reference: FileReference,
    context: FileContext,
  ): Promise<FilePresentation>
  /** Portable bytes of an image for copy and print. Named images need it. */
  exportImage?(
    reference: FileReference,
    context: FileContext,
  ): Promise<PortableImage>
  /** Adds an Open icon button to file cards; also what a placeholder's `action` button calls unless `placeholderAction` is set. */
  open?(reference: FileReference, context: DocumentContext): void
  /** What a placeholder's `action` button calls instead of `open`. Adds no other button. */
  placeholderAction?(reference: FileReference, context: DocumentContext): void
  /** Who receives a dropped image file while there is no `images` adapter: the host (`'host'`, the default) or nobody (`'refuse'`, with `image-unsupported`). Read at mount. */
  imageDrops?: 'host' | 'refuse'
  /** Called for a context-menu request on a file card. */
  contextMenu?(
    reference: FileReference,
    point: ClientPoint,
    context: DocumentContext,
  ): void
}
/** A position in CSS pixels in the web view's client area, as in DOM pointer events. */
export interface ClientPoint {
  clientX: number
  clientY: number
}
/** What the host read from the native clipboard. */
export interface ClipboardInput {
  text: string
  /** Explicit Markdown source. It takes precedence over `text` and `html`. */
  markdown?: string
  html?: string
  /** Bytes for the images that `html` refers to. */
  images?: CapturedImage[]
}
/** An image in clipboard output. */
export interface ClipboardImage {
  /** The authored reference. Empty for the picture of a diagram. */
  reference: string
  alt: string
  image?: PortableImage
  /** Why `image` is missing. */
  error?: string
}
/** What `clipboardSnapshot` copies: the whole document or the current selection. */
export type ClipboardScope = 'document' | 'selection'
/** A document written for other apps, with the document version it was written from. */
export interface PortableDocument extends DocumentVersion {
  /** Not what the host saves: loading it back loses the empty paragraphs. */
  markdown: string
  /** The readable text that `clipboardSnapshot` gives for the document. It asks no adapter, so an image or a file goes by the name it has in the document, or stays as Markdown in an editor with no `images` or `files` adapter. */
  text: string
}
/** Clipboard content, with the document version it was copied from. */
export interface ClipboardOutput extends DocumentVersion {
  text: string
  html: string
  markdown: string
  images: ClipboardImage[]
  diagrams: ClipboardDiagram[]
}
/** A complete Mermaid diagram in clipboard output. */
export interface ClipboardDiagram {
  source: string
  /** A PNG of the rendered diagram. */
  image?: PortableImage
  /** Why `image` is missing. The source is still in the output. */
  error?: string
}
/** Output that degraded, such as a diagram printed as code or a file printed as a description. */
export interface PrintableWarning {
  code:
    | 'diagram-unavailable'
    | 'attachment-fallback'
    | 'attachment-unavailable'
    | 'image-unavailable'
  message: string
  /** The image's alt text, only with `image-unavailable`. Empty when there is none. With a `FileAdapter`, the file's label, or else the alt text or the reference. */
  description?: string
}
/** Choices for one `printableSnapshot` call. */
export interface PrintableOptions {
  /** Used in place of `ImageAdapter.exportImage` for this page only, such as for smaller pictures in a PDF. Images that `FileAdapter.exportImage` exports still come from it. */
  exportImage?: ImageAdapter['exportImage']
  /** What to do with an image that can't be embedded. `'reject'`, the default, rejects with `image-unavailable`. `'describe'` prints its description, worded by the `imageUnavailable` label, and adds an `image-unavailable` warning. In a block that InkKit keeps as source, such an image prints as that source, with one warning for them all. */
  missingImages?: 'reject' | 'describe'
  /** What to do when the document changes before the page is ready. `'reject'`, the default, rejects with `stale-document`. `'continue'` prints the document as it stood at the call, whatever is edited or loaded meanwhile; only `destroy()` stops it. The call itself still rejects during a composition or an image import. */
  onEdit?: 'reject' | 'continue'
}
/** The whole document, ready to print. The host owns the Print or PDF command. */
export interface PrintableDocument extends DocumentVersion {
  format: DocumentFormat
  /** A standalone HTML document with the print CSS embedded and `data:` images only. */
  html: string
  /** The print CSS on its own. */
  styles: string
  /** The images, in the order they appear in `html`. */
  assets: readonly PortableImage[]
  warnings: readonly PrintableWarning[]
}

/** A range of readable text: zero-based UTF-16 offsets in the snapshot `snapshotId` names, `to` exclusive. */
export interface TextRange {
  snapshotId: string
  from: number
  to: number
}
/** The editor's readable text and selection. Ranges from it go stale when the document changes. */
export interface ReadableTextSnapshot extends DocumentVersion {
  snapshotId: string
  format: DocumentFormat
  mode: 'source' | 'formatted'
  text: string
  selection: TextRange
}
/** What a find session shows: how many matches the query has and which one the selection is on. */
export interface FindState extends DocumentVersion {
  /** The query, or an empty string when there is none. */
  query: string
  /** The position, from 1, of the match the selection covers exactly, or 0. */
  current: number
  /** The number of matches, or a lower bound when `capped` is `true` or while an edit's count waits for typing to pause. */
  total: number
  /** Whether counting stopped at 10,000 matches. Matches past the first 10,000 are not highlighted, and `current` is 0 on one of them. */
  capped: boolean
}
/** A find bar's state and commands. Open one with `InkKitEditor.findSession`. */
export interface FindSession {
  /** The current state. It does not call the change handler. */
  state(expectedGeneration?: number): FindState
  /** Sets the query, highlights its matches and selects one: the first at or after the selection, or the last before it with `direction: 'previous'`. With the same query, the selection moves to the next or previous match, wrapping at the ends. Returns whether there is a match. Throws `invalid-argument` for a `direction` other than `next`, `previous`, `null` or omitted. */
  find(
    query: string,
    options?: { direction?: 'next' | 'previous' },
    expectedGeneration?: number,
  ): boolean
  /** Moves to the next match, wrapping at the end. Returns whether there is a match. */
  next(expectedGeneration?: number): boolean
  /** Moves to the previous match, wrapping at the start. Returns whether there is a match. */
  previous(expectedGeneration?: number): boolean
  /** Replaces the selected match, or the next one, and selects the one after. Returns whether the text changed; a match that already reads as the replacement is skipped. */
  replace(
    query: string,
    replacement: string,
    expectedGeneration?: number,
  ): boolean
  /** Replaces every match and returns how many were replaced. */
  replaceAll(
    query: string,
    replacement: string,
    expectedGeneration?: number,
  ): number
  /** Clears the query and the highlights. */
  clear(expectedGeneration?: number): void
  /** Stops the session: it clears the highlights and its handler is not called again. Safe to repeat. */
  close(): void
}
/** A rectangle in CSS pixels in the web view's client coordinate space. */
export interface TextRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}
/** How far host chrome covers each edge of the visible area, in non-negative CSS pixels. */
export interface ViewportInsets {
  top: number
  right: number
  bottom: number
  left: number
}
/** Where the editor scrolls, and the edges your own interface covers, for `setViewport`. */
export interface ViewportOptions {
  /** The element that scrolls. It must be the root or an ancestor of it. Defaults to the root. */
  scrollContainer?: HTMLElement
  /** CSS pixels at each edge that floating host controls cover. */
  insets?: Partial<ViewportInsets>
}
/** Where `revealTextRange` and `navigateHeading` put their target. */
export interface RevealOptions {
  /** `'nearest'` scrolls the least that shows the target. `'start'` puts the top of the target's first line at the top of the visible area that `setViewport` describes, plus `margin`, and scrolls to the end of the document when it cannot scroll that far. Defaults to `'nearest'`. */
  align?: 'nearest' | 'start'
  /** CSS pixels, not negative, between the top of the visible area and the target with `align: 'start'`. Defaults to 0. */
  margin?: number
}
/** The editor's viewport, as `viewport()` reports it. */
export interface ViewportSnapshot {
  /** The visible area, less the insets. */
  rect: TextRect
  insets: ViewportInsets
  /** The combined scroll offsets of the container and, in source and TXT modes, the textarea. */
  scrollTop: number
  scrollLeft: number
}
/** Built-in editor text. Hosts can override individual labels at mount time. */
export interface EditorLabels {
  suggestions: string
  suggestionsEmpty: string
  suggestionsLoading: string
  slashHeading1: string
  slashHeading2: string
  slashHeading3: string
  slashBulletList: string
  slashOrderedList: string
  slashTaskList: string
  taskCheckbox: string
  slashQuote: string
  slashCodeBlock: string
  slashTable: string
  slashCallout: string
  slashDivider: string
  slashDiagram: string
  slashNote: string
  slashTip: string
  slashImportant: string
  slashWarning: string
  slashCaution: string

  formattedEditor: string
  /** Accessible name of the formatted surface while an RTF document is loaded. */
  richTextEditor: string
  plainTextEditor: string
  sourceEditor: string
  placeholder: string
  copyCode: string
  codeLanguage: string
  codeLanguageSearch: string
  codeWrap: string
  codeAuto: string
  codePlainText: string
  expandCallout: string
  collapseCallout: string
  /** The fold button of an expanded heading, followed by the heading's text in its accessible name. */
  foldHeading: string
  /** The fold button of a folded heading, followed by the heading's text in its accessible name. */
  unfoldHeading: string
  diagramRendering: string
  /** Prefix shown, and written into a copy, before the renderer's diagnostic message. */
  diagramUnavailable: string
  /** Prefix followed by the authored footnote label. */
  footnote: string
  tableAddRow: string
  tableAddColumn: string
  tableDeleteRow: string
  tableDeleteColumn: string
  tableAlignLeft: string
  tableAlignCenter: string
  tableAlignRight: string
  tableMoveColumn: string
  tableMoveRow: string
  fileLoading: string
  fileMissing: string
  fileError: string
  fileRetry: string
  fileOpen: string
  filePreviewUnavailable: string
  filePDFPreview: string
  imageResize: string
  wikiMissing: string
  /** The hint under a link that Mod-click opens, in an editable editor. Empty text draws none. */
  linkOpenHint: string
  /** Name of an author comment, which stays out of the readable text. */
  comment: string
  /** Name of a block of Markdown InkKit keeps as authored and does not render. */
  preservedMarkdown: string
  /** Accessible name of the list of front matter properties. */
  frontMatter: string
  /** Button that shows front matter's YAML to edit. */
  editFrontMatter: string
  /** What a screen reader announces when a diagram the user is editing settles on an error. The parser's diagnostic is the preview's description. */
  diagramErrorAnnouncement?: string
  /** What a screen reader announces when a diagram the user is editing renders after an announced error. */
  diagramRendered?: string
  /** Name of an image that has no alt text, in copied, printed and readable text, and the alt text of a pasted image that has no file name. */
  imageFallbackName?: string
  /** Copied text for an image that cannot be exported, its printed text with `missingImages: 'describe'`, and the text a pasted image that cannot be imported leaves in the document. `{alt}` is the image's alt text. */
  imageUnavailable?: string
  /** Accessible name of the button that opens a diagram's display menu, and of the menu. */
  diagramMenu?: string
  /** Menu item that shows only the diagram. */
  diagramViewDiagram?: string
  /** Menu item that shows the code and the diagram. */
  diagramViewBoth?: string
  /** Menu item that shows only the code. */
  diagramViewCode?: string
  /** Menu item that copies the diagram as a PNG. */
  diagramCopyImage?: string
  /** Menu item that copies the diagram's source. */
  diagramCopyCode?: string
  /** Alt text of a copied diagram image. `{source}` is the diagram source. */
  diagramImageAlt?: string
  /** Alt text of a printed diagram image. */
  printedDiagramAlt?: string
  /** Printed message for a diagram that cannot be drawn, when the renderer gives no message. */
  diagramNotRendered?: string
  /** Printed sentence that follows a diagram's failure message. */
  diagramSourcePrinted?: string
  /** Name of a file that has no label, in copied and printed text. */
  fileFallbackName?: string
  /** Copied and printed text for a file that is missing. `{label}` is the file's label. */
  fileDescriptionMissing?: string
  /** Copied and printed text for a file that failed to load. `{label}` is the file's label. */
  fileDescriptionError?: string
  /** Copied and printed text for a file shown as a card. `{kind}` is the kind's name and `{label}` the file's label. */
  fileDescription?: string
  /** Kind name for an audio file in `fileDescription`. */
  fileKindAudio?: string
  /** Kind name for a video file in `fileDescription`. */
  fileKindVideo?: string
  /** Kind name for a PDF in `fileDescription`. */
  fileKindPDF?: string
  /** Kind name for any other file in `fileDescription`. */
  fileKindFile?: string
}
/** What a Mermaid block shows: its code, its diagram, or both. */
export type DiagramDisplay = 'both' | 'diagram' | 'code'
/** An outline entry. Pass it back to `navigateHeading`; it goes stale when the document changes. */
export interface Heading extends Readonly<DocumentVersion> {
  /** Opaque. It belongs to the loaded document and editing mode. */
  readonly id: string
  /** 1 to 6. */
  readonly level: number
  readonly text: string
}
/** A command for `table`. `insert` makes a table where the selection is not in one; the others work on the table at the selection. */
export type TableCommand =
  | 'insert'
  | 'addRowBefore'
  | 'addRowAfter'
  | 'addColumnBefore'
  | 'addColumnAfter'
  | 'deleteRow'
  | 'deleteColumn'
  | 'deleteTable'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'moveRowUp'
  | 'moveRowDown'
  | 'moveColumnLeft'
  | 'moveColumnRight'
  | 'sortRows'
  | 'exit'
/** Where `moveBlock` moves the blocks at the selection. */
export type BlockMoveDirection = 'up' | 'down'
/** Each option belongs to one command; any other combination is refused. */
export interface TableOptions {
  /** `insert`: 1 to 100, counting the header row. Defaults to 3. */
  rows?: number
  /** `insert`: 1 to 100. Defaults to 2. */
  columns?: number
  /** `sortRows`: zero-based. Defaults to the column of the selection. */
  column?: number
  /** `sortRows`. Defaults to `ascending`. */
  order?: 'ascending' | 'descending'
  /** `sortRows`. Defaults to `text`. */
  comparison?: 'text' | 'number'
}

/** A built-in slash menu command. */
export type SlashCommandName =
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'quote'
  | 'codeBlock'
  | 'table'
  | 'callout'
  | 'divider'
  | 'diagram'
/** A slash menu command the host adds. */
export interface SlashCommand {
  /** The name shown in the menu, which typing after `/` matches. */
  name: string
  /** More words that typing after `/` matches. */
  keywords?: readonly string[]
  /** Returns Markdown to insert in place of the trigger. Undefined cancels the action. */
  action(
    context: DocumentContext,
  ): string | undefined | Promise<string | undefined>
}
/** The menu of blocks offered when the person types `/` on an empty line. */
export interface SlashMenuOptions {
  /** Defaults to false. See `setSlashMenuEnabled`. */
  enabled?: boolean
  /** The built-in commands to offer, in their fixed order. Defaults to all. */
  commands?: readonly SlashCommandName[]
  /** Commands of your own, offered after the built-in ones. */
  customCommands?: readonly SlashCommand[]
}
