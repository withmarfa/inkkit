import { tableShortcut } from './editor-keymap'
import type { SlashMenuOptions } from './types'
import { slashMenuOptions } from './slash-menu'
import { defaultLabels } from './labels'
import { extraLinkSchemes } from './link-safety'
import { documentFormats } from './formats'
import { readRichTextDocument, richTextText } from './formats/rich-text-model'
import { tableCommands } from './tables'
import {
  InkKitError,
  type ClientPoint,
  type LinkMenuTarget,
  type DocumentFormat,
  type DocumentSnapshot,
  type TextDocumentFormat,
  type ImageAdapter,
  type FileAdapter,
  type WikiLinkAdapter,
  type CapturedImage,
  type DiagramDisplay,
  type PortableImage,
  type ClipboardInput,
  type ClipboardOutput,
  type ClipboardScope,
  type DocumentVersion,
  type EditorLabels,
  type TableCommand,
  type RevealOptions,
  type PrintableOptions,
} from './types'
import {
  expectArray,
  expectGeneration,
  expectInteger,
  expectNumber,
  expectOneOf,
  expectRecord,
  expectString,
  invalidArgument,
  isOmitted,
  optionalBoolean,
  optionalRecord,
  optionalString,
} from './errors'

const diagramDisplays = [
  'both',
  'diagram',
  'code',
] as const satisfies readonly DiagramDisplay[]

/** An inline format that `CaretState` can report. */
export type Mark =
  | 'bold'
  | 'italic'
  | 'strikethrough'
  | 'highlight'
  | 'underline'
  | 'superscript'
  | 'subscript'
  | 'code'
  | 'link'

/** The kind of block that holds the start of the selection. Any other block reports `paragraph`. `literalMarkdown` is a block kept as source, which takes text but no images. */
export type Block =
  | { type: 'paragraph' }
  | { type: 'heading'; level: number } // `level` is 1 to 6
  | { type: 'codeBlock' }
  | { type: 'literalMarkdown' }
  | { type: 'bulletList' }
  | { type: 'orderedList' }
  | { type: 'taskList' }

/** A TXT document is always `source`, an RTF document always `formatted`. */
export type EditingMode = 'source' | 'formatted'
export const editingModes: readonly EditingMode[] = ['source', 'formatted']

/** The formatting at the selection, for host toolbars. */
export interface CaretState {
  /** At a caret, the marks the next typed text takes. For a range, every mark found in it. */
  marks: Mark[]
  block: Block
  /** One quote holds the whole selection; the block is what sits inside it. */
  quoted: boolean
  /** The address of the link at the caret or first in the range, as the document holds it. Present exactly when `marks` includes `'link'`. */
  href?: string
  /** In an RTF document, the alignment of the paragraph that holds the start of the selection. */
  align?: 'left' | 'center' | 'right' | 'justify'
}

export const formatCommands = [
  'heading1',
  'heading2',
  'heading3',
  'heading4',
  'heading5',
  'heading6',
  'paragraph',
  'bold',
  'italic',
  'strikethrough',
  'highlight',
  'underline',
  'superscript',
  'subscript',
  'code',
  'codeBlock',
  'quote',
  'bulletList',
  'orderedList',
  'taskList',
  'toggleTask',
  'alignLeft',
  'alignCenter',
  'alignRight',
  'alignJustify',
  'link',
] as const

/** A command for `format`. */
export type FormatCommand = (typeof formatCommands)[number]

/** `destination` goes only with `link`, and `language` only with `codeBlock`. */
export interface FormatOptions {
  destination?: string
  language?: string
}

export function formatOptions(
  command: unknown,
  options: unknown,
): FormatOptions | undefined {
  expectOneOf(command, formatCommands, 'command')
  const allowed =
    command === 'link'
      ? ['destination']
      : command === 'codeBlock'
        ? ['language']
        : []
  const record = optionalRecord(options, 'options', allowed)
  if (!record) return undefined
  return {
    destination: optionalString(record.destination, 'options.destination'),
    language: optionalString(record.language, 'options.language'),
  }
}

/** A key press for `keyDown`. An omitted modifier is not held. */
export interface KeyInput {
  key: string
  code?: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}

export const keyModifiers = [
  'metaKey',
  'ctrlKey',
  'altKey',
  'shiftKey',
] as const

export function keyInput(value: unknown): Required<KeyInput> {
  const record = expectRecord(value, 'input', ['key', 'code', ...keyModifiers])
  const input = {
    key: expectString(record.key, 'input.key'),
    code: optionalString(record.code, 'input.code') ?? '',
  } as Required<KeyInput>
  for (const name of keyModifiers)
    input[name] = optionalBoolean(record[name], `input.${name}`) ?? false
  return input
}

/** An image to insert by the reference its adapter already stored it under. */
export interface ImageInsertion {
  reference: string
  alt: string
  title?: string
}

export function imageInsertions(value: unknown): ImageInsertion[] {
  return expectArray(value, 'images').map((image, index) => {
    const name = `images[${index}]`
    const record = expectRecord(image, name, ['reference', 'alt', 'title'])
    return {
      reference: expectString(record.reference, `${name}.reference`),
      alt: expectString(record.alt, `${name}.alt`),
      title: optionalString(record.title, `${name}.title`),
    }
  })
}

export function clientPoint(value: unknown, name: string): ClientPoint {
  const point = expectRecord(value, name, ['clientX', 'clientY'])
  return {
    clientX: expectNumber(point.clientX, `${name}.clientX`),
    clientY: expectNumber(point.clientY, `${name}.clientY`),
  }
}

/** A name in `Keymap`. */
export type ShortcutName =
  | Exclude<FormatCommand, 'link'>
  | 'undo'
  | 'redo'
  | 'moveBlockUp'
  | 'moveBlockDown'
  | 'indent'
  | 'outdent'
  | 'openLink'
  | `table${Capitalize<TableCommand>}`

/** Host bindings in ProseMirror key notation, by shortcut name. */
export type Keymap = Partial<Record<ShortcutName, readonly string[]>>

export const formatShortcuts = formatCommands.filter(
  (command): command is Exclude<FormatCommand, 'link'> => command !== 'link',
)

export const shortcutNames: readonly ShortcutName[] = [
  ...formatShortcuts,
  'undo',
  'redo',
  'moveBlockUp',
  'moveBlockDown',
  'indent',
  'outdent',
  'openLink',
  ...tableCommands.map(tableShortcut),
]

export function keymapBindings(value: unknown, name: string): Keymap {
  const record = expectRecord(value, name, shortcutNames)
  const keymap: Record<string, readonly string[]> = {}
  for (const [shortcut, keys] of Object.entries(record)) {
    if (isOmitted(keys)) continue
    keymap[shortcut] = expectArray(keys, `${name}.${shortcut}`).map(
      (key, index) => expectString(key, `${name}.${shortcut}[${index}]`),
    )
  }
  return keymap
}

export function printableOptions(value: unknown): PrintableOptions {
  const record =
    optionalRecord(value, 'options', [
      'exportImage',
      'missingImages',
      'onEdit',
    ]) ?? {}
  const { exportImage, missingImages, onEdit } = record
  if (!isOmitted(exportImage) && typeof exportImage !== 'function')
    throw invalidArgument('options.exportImage must be a function')
  return {
    exportImage: (exportImage ?? undefined) as PrintableOptions['exportImage'],
    missingImages: isOmitted(missingImages)
      ? 'reject'
      : expectOneOf(
          missingImages,
          ['reject', 'describe'],
          'options.missingImages',
        ),
    onEdit: isOmitted(onEdit)
      ? 'reject'
      : expectOneOf(onEdit, ['reject', 'continue'], 'options.onEdit'),
  }
}

export const footnoteTargets = ['definition', 'reference'] as const

export function footnoteLabel(label: string): boolean {
  return !!label && !/[\s\[\]\\]/.test(label) && label.length <= 999
}

/** Hints for the browser's input features. A field left out takes its default. */
export interface TextInputPreferences {
  spellcheck?: boolean
  autocorrect?: boolean
  autocapitalize?: 'off' | 'none' | 'on' | 'sentences' | 'words' | 'characters'
  /** Typing a quote or `--` gives a curly quote or a dash, in formatted mode. Off unless true. */
  smartPunctuation?: boolean
  /** Typing `(`, `[`, `{`, `"` or `'` also inserts its closer. Off unless true. */
  pairBrackets?: boolean
  /** Return in a list item starts the next item. Defaults to true. */
  continueLists?: boolean
  /** What Tab inserts in source and TXT modes. Defaults to `'tab'`. */
  indent?: 'tab' | 'spaces'
  /** The width of one indent made of spaces: an integer from 1 to 8. Defaults to 4. */
  indentWidth?: number
  /** How a paste reads the clipboard; `'plainText'` inserts its plain text literally. Defaults to `'formatted'`. */
  paste?: PasteRoute
}

/** How a paste reads the clipboard: as formatting, or as literal plain text. */
export type PasteRoute = 'formatted' | 'plainText'

export const pasteRoutes = ['formatted', 'plainText'] as const

export const indentValues = ['tab', 'spaces'] as const

export const autocapitalizeValues = [
  'off',
  'none',
  'on',
  'sentences',
  'words',
  'characters',
] as const

export function textInputPreferences(
  value: unknown,
  name: string,
): TextInputPreferences {
  const record = expectRecord(value, name, [
    'spellcheck',
    'autocorrect',
    'autocapitalize',
    'smartPunctuation',
    'pairBrackets',
    'continueLists',
    'indent',
    'indentWidth',
    'paste',
  ])
  return {
    spellcheck: optionalBoolean(record.spellcheck, `${name}.spellcheck`),
    autocorrect: optionalBoolean(record.autocorrect, `${name}.autocorrect`),
    smartPunctuation: optionalBoolean(
      record.smartPunctuation,
      `${name}.smartPunctuation`,
    ),
    pairBrackets: optionalBoolean(record.pairBrackets, `${name}.pairBrackets`),
    continueLists: optionalBoolean(
      record.continueLists,
      `${name}.continueLists`,
    ),
    indent: isOmitted(record.indent)
      ? undefined
      : expectOneOf(record.indent, indentValues, `${name}.indent`),
    indentWidth: isOmitted(record.indentWidth)
      ? undefined
      : expectInteger(record.indentWidth, `${name}.indentWidth`, {
          min: 1,
          max: 8,
        }),
    autocapitalize: isOmitted(record.autocapitalize)
      ? undefined
      : expectOneOf(
          record.autocapitalize,
          autocapitalizeValues,
          `${name}.autocapitalize`,
        ),
    paste: isOmitted(record.paste)
      ? undefined
      : expectOneOf(record.paste, pasteRoutes, `${name}.paste`),
  }
}

/** Presentation settings that never touch the document, its revision, history or output. A field left out takes its default. */
export interface DisplayPreferences {
  /** In formatted mode, a control beside each top-level heading hides what follows it. Off unless true. */
  foldHeadings?: boolean
  /** In formatted mode, each code block numbers its lines. Off unless true. */
  codeLineNumbers?: boolean
  /** In formatted mode, how YAML front matter shows: `'source'` (the default) or `'properties'`, a list of its properties.
   *  YAML that is not a readable mapping, or holds more than 5,000 values, stays as source, as does front matter
   *  while the reader loads. A reader that fails to load reports one `internal` `InkKitError`, with the failure as its `cause`, to `events.error`. */
  frontMatter?: 'source' | 'properties'
}

export function displayPreferences(
  value: unknown,
  name: string,
): DisplayPreferences {
  const record = expectRecord(value, name, [
    'foldHeadings',
    'codeLineNumbers',
    'frontMatter',
  ])
  return {
    foldHeadings: optionalBoolean(record.foldHeadings, `${name}.foldHeadings`),
    codeLineNumbers: optionalBoolean(
      record.codeLineNumbers,
      `${name}.codeLineNumbers`,
    ),
    frontMatter: isOmitted(record.frontMatter)
      ? undefined
      : expectOneOf(
          record.frontMatter,
          ['source', 'properties'],
          `${name}.frontMatter`,
        ),
  }
}

/** Mount options. Adapters, `formats`, `labels`, `linkSchemes` and `rendering` are fixed at mount. */
export interface EditorOptions<F extends DocumentFormat = TextDocumentFormat> {
  /** The formats the host offers, listed by `formats`. Defaults to `['md', 'txt']`. Fixed at mount. */
  formats?: readonly F[]
  /** Shows, imports and exports images. Without it and `files`, image Markdown stays literal. */
  images?: ImageAdapter
  /** Opt-in block suggestions on an empty line. `setSlashMenuEnabled` turns it on or off later. */
  slashMenu?: SlashMenuOptions
  /** Resolves path images and `![[name]]` embeds into images, audio, video, PDFs and file cards. */
  files?: FileAdapter
  /** Resolves and opens `[[wiki links]]`. Without it they stay literal. */
  wikiLinks?: WikiLinkAdapter
  /** Defaults to true. See `setEditable`. */
  editable?: boolean
  /** See `setTextInputPreferences`. */
  textInput?: TextInputPreferences
  /** See `setDisplayPreferences`. */
  display?: DisplayPreferences
  /** Replaces built-in text and accessible names. */
  labels?: Partial<EditorLabels>
  /** See `setKeymap`. */
  keymap?: Keymap
  /** Schemes beyond `http`, `https`, `mailto` and `tel` that links may use, such as `things`.
   *  Fixed at mount. */
  linkSchemes?: readonly string[]
  /** What the editor draws besides text. Fixed at mount. */
  rendering?: {
    /** Defaults to true. */
    codeHighlighting?: boolean
    /** Defaults to true. */
    diagramPreview?: boolean
    /** What each Mermaid block in a loaded document shows: `'both'` (the default), `'diagram'` or `'code'`. A person changes one block from its menu; the choice is never saved and resets when a document loads. A block the person adds shows both, unless it has the source of a block removed earlier, which keeps that block's view. Has no effect without diagram previews. Fixed at mount. */
    diagramDisplay?: DiagramDisplay
    /** Draws the display menu at the upper right of each Mermaid block. Defaults to true. With `false` a block has no menu button and no extra Tab stop, its Copy button and language picker keep their place, and a person cannot change its view or copy it as an image. Has no effect without diagram previews. Fixed at mount. */
    diagramMenu?: boolean
    /** Draws the caret at text height in formatted mode, where a fine pointer is the primary
     *  input. Defaults to true. */
    drawnSelection?: boolean
  }
}

export const adapterNames = ['images', 'files', 'wikiLinks'] as const

export function offeredFormats(
  value: unknown,
  name: string,
): readonly DocumentFormat[] {
  const formats = expectArray(value, name).map((format, index) =>
    expectOneOf(format, documentFormats, `${name}[${index}]`),
  )
  if (!formats.length)
    throw invalidArgument(`${name} must list at least one format`)
  if (new Set(formats).size !== formats.length)
    throw invalidArgument(`${name} must not list a format twice`)
  return formats
}

export function editorOptions(value: unknown): EditorOptions {
  const options =
    optionalRecord(value, 'options', [
      ...adapterNames,
      'editable',
      'textInput',
      'display',
      'labels',
      'keymap',
      'linkSchemes',
      'rendering',
      'slashMenu',
      'formats',
    ]) ?? {}
  for (const name of adapterNames)
    optionalRecord(options[name], `options.${name}`)
  const wiki = options.wikiLinks as WikiLinkAdapter | undefined
  if (wiki?.suggest != null && typeof wiki.suggest !== 'function')
    throw invalidArgument('wikiLinks.suggest must be a function')
  const files = options.files as FileAdapter | undefined
  if (
    files?.placeholderAction != null &&
    typeof files.placeholderAction !== 'function'
  )
    throw invalidArgument('files.placeholderAction must be a function')
  if (files?.imageDrops != null)
    expectOneOf(files.imageDrops, ['host', 'refuse'], 'files.imageDrops')
  optionalBoolean(options.editable, 'options.editable')
  if (!isOmitted(options.textInput))
    textInputPreferences(options.textInput, 'options.textInput')
  if (!isOmitted(options.display))
    displayPreferences(options.display, 'options.display')
  if (!isOmitted(options.keymap))
    keymapBindings(options.keymap, 'options.keymap')
  const linkSchemes = isOmitted(options.linkSchemes)
    ? undefined
    : extraLinkSchemes(options.linkSchemes, 'options.linkSchemes')
  const rendering = optionalRecord(options.rendering, 'options.rendering', [
    'codeHighlighting',
    'diagramPreview',
    'diagramDisplay',
    'diagramMenu',
    'drawnSelection',
  ])
  optionalBoolean(
    rendering?.codeHighlighting,
    'options.rendering.codeHighlighting',
  )
  optionalBoolean(rendering?.diagramPreview, 'options.rendering.diagramPreview')
  optionalBoolean(rendering?.diagramMenu, 'options.rendering.diagramMenu')
  if (!isOmitted(rendering?.diagramDisplay))
    expectOneOf(
      rendering?.diagramDisplay,
      diagramDisplays,
      'options.rendering.diagramDisplay',
    )
  optionalBoolean(rendering?.drawnSelection, 'options.rendering.drawnSelection')
  const labels = optionalRecord(
    options.labels,
    'options.labels',
    Object.keys(defaultLabels),
  )
  return {
    ...options,
    formats: isOmitted(options.formats)
      ? undefined
      : offeredFormats(options.formats, 'options.formats'),
    slashMenu: slashMenuOptions(options.slashMenu),
    linkSchemes,
    labels:
      labels &&
      Object.fromEntries(
        Object.entries(labels)
          .filter(([, label]) => !isOmitted(label))
          .map(([key, label]) => [
            key,
            expectString(label, `options.labels.${key}`),
          ]),
      ),
  } as EditorOptions
}

/** What the editor can do now. Availability is the state at the time of the call, not a promise. */
export interface CommandState extends DocumentVersion {
  format: DocumentFormat
  mode: EditingMode
  editable: boolean
  /** Text composition (IME) is in progress. */
  composing: boolean
  /** An image import is running. */
  pending: boolean
  caret: CaretState
  /** Present when the selection is in a table. `rows` includes the header row. */
  table?: { row: number; column: number; rows: number; columns: number }
  commands: {
    undo: boolean
    redo: boolean
    insertText: boolean
    paste: boolean
    replace: boolean
    replaceSource: boolean
    insertImages: boolean
    appendImages: boolean
    insertPaths: boolean
    insertFootnote: boolean
    editReferenceDefinition: boolean
    format: Record<FormatCommand, boolean>
    /** Whether `table(command)` applies at the selection now, for every command. */
    table: Record<TableCommand, boolean>
    moveBlockUp: boolean
    moveBlockDown: boolean
  }
}

/** Why a paste or drop left files out: the file is `not-an-image`; the caret is in a `code-block` or a Markdown block kept as source; the editor is in `source-mode`; `textInput.paste` is `'plainText'`; the document is `rich-text`; or an image was dropped as a file with no HTML (`drop-without-html`), which InkKit doesn't import and your app didn't take through `files.imageDrops`. Your app takes them only when you mount without an `images` adapter. */
export type OmittedFilesReason =
  | 'not-an-image'
  | 'code-block'
  | 'source-mode'
  | 'plain-text-preference'
  | 'rich-text'
  | 'drop-without-html'

/** How many files of one paste or drop were left out, and why. */
export interface OmittedFiles {
  reason: OmittedFilesReason
  /** The file entries the paste or drop carried for this reason. One picture can arrive as several, such as PNG and TIFF, so it can exceed the number of pictures. */
  count: number
}

/** The host's handlers, passed to `mount`. Only `changed` is required. `F` is the formats offered. */
export interface EditorEvents<F extends DocumentFormat = TextDocumentFormat> {
  /** The document changed. Not sent for a load, a reload or a refused edit. `snapshot` is unchecked: it may hold
   *  uncommitted composition text and does not wait for a pending import. To save, call `snapshot()`, which refuses while either is under way. */
  changed(snapshot: DocumentSnapshot<F>): void
  /** Availability or the caret changed, and once after each load. */
  commandStateChanged?(state: CommandState): void
  /** A paste or drop went in without some of its files. Called once, after the rest of the paste or drop went in, with a count for each reason. Not called when nothing was left out or the paste was refused. */
  filesOmitted?(omitted: OmittedFiles[]): void
  /** A primary click with Mod on a link. Without it, links don't open. In an editor that can't be
   *  edited, a plain click opens it too. */
  openLink?(href: string): void
  /** The person asked for the context menu on a link. InkKit selects the link, then calls this with the link and
   *  the pointer position. Without it, the web view's own menu shows. */
  linkMenu?(link: LinkMenuTarget, point: ClientPoint): void
  /** The person clicked Copy on a code block or chose Copy Code on a diagram. Without this handler, neither is drawn. */
  copy?(text: string): void
  /** The person chose Copy Image on a diagram. Write `image`, a PNG, to the system clipboard, then resolve; a throw or rejection reaches `error` as `clipboard-unavailable`. Without this handler, the menu has no Copy Image. */
  copyImage?(image: PortableImage): void | Promise<void>
  /** A failure that no call is waiting for, such as one in an edit the person made, or a step of
   *  `destroy` that failed. */
  error?(error: InkKitError): void
  /** The person copied or cut a selection that holds an image or a diagram. Resolve after the
   *  native clipboard write succeeds; a cut removes the selection only then. */
  clipboard?(content: ClipboardOutput): void | Promise<void>
}

export const requiredEvents = ['changed'] as const
export const optionalEvents = [
  'commandStateChanged',
  'filesOmitted',
  'openLink',
  'linkMenu',
  'copy',
  'copyImage',
  'error',
  'clipboard',
] as const

export const editorEvents = [
  ...requiredEvents,
  ...optionalEvents,
] as const satisfies readonly (keyof EditorEvents)[]
export const everyEvent: [
  Exclude<keyof EditorEvents, (typeof editorEvents)[number]>,
] extends [never]
  ? true
  : never = true
void everyEvent

/** Wraps handlers so a throw goes to `reportError` and never stops InkKit; `clipboard` and `copyImage` stay unwrapped because their failure is `clipboard-unavailable`. */
export function hostEvents(value: unknown): EditorEvents {
  const events = expectRecord(value, 'events', editorEvents)
  for (const name of editorEvents) {
    const optional = (optionalEvents as readonly string[]).includes(name)
    if (
      typeof events[name] !== 'function' &&
      !(optional && isOmitted(events[name]))
    )
      throw invalidArgument(`events.${name} must be a function`)
  }
  return new Proxy(events, {
    get(target, name) {
      const handler: unknown = Reflect.get(target, name)
      if (
        name === 'clipboard' ||
        name === 'copyImage' ||
        typeof handler !== 'function'
      )
        return handler
      return (...args: unknown[]) => {
        try {
          return handler.apply(target, args)
        } catch (error) {
          if (typeof globalThis.reportError === 'function')
            globalThis.reportError(error)
          else
            setTimeout(() => {
              throw error
            })
        }
      }
    },
  }) as unknown as EditorEvents
}

export interface LoadInput {
  documentId: string
  generation: number
  format: DocumentFormat
  text: string
}

export function documentInput(
  value: unknown,
  offered: readonly DocumentFormat[],
): LoadInput {
  const input = expectRecord(value, 'input')
  const documentId = expectString(input.documentId, 'input.documentId')
  const generation = expectGeneration(input.generation, 'input.generation')
  const format = expectOneOf(input.format, offered, 'input.format')
  if (format === 'rtf') {
    if (!isOmitted(input.text))
      throw invalidArgument('input.text must be left out for an RTF document')
    return {
      documentId,
      generation,
      format,
      text: richTextText(
        readRichTextDocument(input.document, 'input.document'),
      ),
    }
  }
  if (!isOmitted(input.document))
    throw invalidArgument(`input.document must be left out for ${format}`)
  return {
    documentId,
    generation,
    format,
    text: expectString(input.text, 'input.text'),
  }
}

export function textRange(value: unknown, name: string): void {
  const range = expectRecord(value, name)
  expectString(range.snapshotId, `${name}.snapshotId`)
  for (const end of ['from', 'to'])
    if (typeof range[end] !== 'number')
      throw invalidArgument(`${name}.${end} must be a number`)
}

export function revealOptions(value: unknown): Required<RevealOptions> {
  const record = optionalRecord(value, 'options', ['align', 'margin']) ?? {}
  return {
    align: isOmitted(record.align)
      ? 'nearest'
      : expectOneOf(record.align, ['nearest', 'start'], 'options.align'),
    margin: isOmitted(record.margin)
      ? 0
      : expectNumber(record.margin, 'options.margin', { min: 0 }),
  }
}

export function headingEntry(value: unknown): void {
  const heading = expectRecord(value, 'heading')
  expectString(heading.id, 'heading.id')
  expectInteger(heading.level, 'heading.level', { min: 1, max: 6 })
  expectString(heading.text, 'heading.text')
  expectString(heading.documentId, 'heading.documentId')
  expectGeneration(heading.generation, 'heading.generation')
  expectInteger(heading.revision, 'heading.revision', { min: 0 })
}

export const clipboardScopes: readonly ClipboardScope[] = [
  'document',
  'selection',
]

export function clipboardInput(value: unknown): ClipboardInput {
  const input = expectRecord(value, 'input', [
    'text',
    'markdown',
    'html',
    'images',
  ])
  return {
    text: expectString(input.text, 'input.text'),
    markdown: optionalString(input.markdown, 'input.markdown'),
    html: optionalString(input.html, 'input.html'),
    images: isOmitted(input.images)
      ? undefined
      : expectArray(input.images, 'input.images').map((image, index) =>
          capturedImage(image, `input.images[${index}]`),
        ),
  }
}

export function capturedImage(value: unknown, name: string): CapturedImage {
  const image = expectRecord(value, name)
  if (!(image.bytes instanceof Uint8Array))
    throw invalidArgument(`${name}.bytes must be a Uint8Array`)
  return {
    bytes: image.bytes,
    mimeType: expectString(image.mimeType, `${name}.mimeType`),
    filename: optionalString(image.filename, `${name}.filename`),
    source: optionalString(image.source, `${name}.source`),
  }
}
